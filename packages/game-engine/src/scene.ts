import {
  type Environment,
  formatSpeech,
  isSceneCharacterKind,
  type MapObject,
  type Position,
  type PublicSnapshot,
  PublicSnapshotSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
  type SceneChange,
  type SocialInteraction,
} from '@five-people/contracts';
import Phaser from 'phaser';
import {
  type CharacterMood,
  describeReflection,
  findPresentationPath,
  getCharacterMood,
  getRoomStyle,
  getSceneCameraZoom,
  movementStepDuration,
  ROOM_TILE_SIZE,
  speechPanelDuration,
  validatePublicReplay,
} from './index.js';

type AgentStatus = PublicSnapshot['agents'][number]['status'];
const MOODS: CharacterMood[] = [
  'calm',
  'positive',
  'hopeful',
  'joyful',
  'excited',
  'tense',
  'anxious',
  'low',
  'sad',
  'distressed',
  'alert',
];
const MOOD_COLORS: Record<CharacterMood, string> = {
  calm: '#d8e6e1',
  positive: '#b7efb2',
  hopeful: '#a8ead8',
  joyful: '#fff09a',
  excited: '#ffcf70',
  tense: '#ffb2a1',
  anxious: '#ff9a85',
  low: '#b9d1ff',
  sad: '#9ab9da',
  distressed: '#ef7f9a',
  alert: '#ffe49a',
};

const FLOOR_TEXTURE = 'five-people-floor';
const ENVIRONMENT_DEPTH = 10_000;
const LABEL_DEPTH = 10_100;
const UI_DEPTH = 10_200;
const ROOM_COLORS = {
  ink: 0x282b35,
  furniture: 0x795b43,
  wood: 0xa07850,
  green: 0x3c7655,
};

const CHARACTER_COLORS = [
  { hair: 0x3d2925, skin: 0xd9a17c, clothes: 0x4b79a6 },
  { hair: 0x292b38, skin: 0xe7bd91, clothes: 0x87639b },
  { hair: 0x785333, skin: 0xc98968, clothes: 0x478b73 },
  { hair: 0x403531, skin: 0x9b624c, clothes: 0xc27b45 },
  { hair: 0x5b453b, skin: 0xe3b48e, clothes: 0x9a5962 },
];

export class RoomScene extends Phaser.Scene {
  private audioContext: AudioContext | undefined;
  private soundEnabled = false;
  private readonly soundChanged = (event: Event) => {
    const custom = event as CustomEvent<{ enabled: boolean }>;
    this.setSoundEnabled(custom.detail.enabled);
  };
  private readonly initialSnapshot: PublicSnapshot;
  private readonly agentPositions = new Map<string, Position>();
  private readonly agentStatuses = new Map<string, AgentStatus>();
  private readonly agentMoods = new Map<string, CharacterMood>();
  private readonly agents = new Map<
    string,
    {
      sprite: Phaser.GameObjects.Sprite;
      name: Phaser.GameObjects.Text;
      mood: Phaser.GameObjects.Text;
    }
  >();
  private readonly objects = new Map<string, MapObject>();
  private readonly objectSprites = new Map<
    string,
    Phaser.GameObjects.Container
  >();
  private sequence: number;
  private subtitle: HTMLParagraphElement | undefined;
  private characterRecap: HTMLDivElement | undefined;
  private inspectedAgent: string | undefined;
  private inspectedObject: string | undefined;
  private recapDismissal: Phaser.Time.TimerEvent | undefined;
  private speechBubble: HTMLDivElement | undefined;
  private speakingAgent: string | undefined;
  private speechDismissal: Phaser.Time.TimerEvent | undefined;
  private actionCue: Phaser.GameObjects.Container | undefined;
  private weatherOverlay: Phaser.GameObjects.Rectangle | undefined;
  private sceneOverlay: Phaser.GameObjects.Graphics | undefined;
  private environment: Environment;
  private readonly onInspectAgent: ((agentId: string) => void) | undefined;

  constructor(
    snapshot: PublicSnapshot,
    onInspectAgent?: (agentId: string) => void,
  ) {
    super({ key: 'FivePeopleRoom' });
    this.initialSnapshot = PublicSnapshotSchema.parse(snapshot);
    this.onInspectAgent = onInspectAgent;
    try {
      this.soundEnabled =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem('five-people-sound') === 'on';
    } catch {
      this.soundEnabled = false;
    }
    this.sequence = this.initialSnapshot.sequence;
    this.environment = structuredClone(
      this.initialSnapshot.environment ?? {
        weather: 'clear',
        lighting: 'normal',
        fire: null,
        smoke: false,
      },
    );
    for (const agent of this.initialSnapshot.agents) {
      this.agentPositions.set(agent.id, { ...agent.position });
      this.agentStatuses.set(agent.id, agent.status);
      if (agent.condition)
        this.agentMoods.set(agent.id, getCharacterMood(agent.condition));
    }
    for (const object of this.initialSnapshot.objects) {
      this.objects.set(object.id, object);
    }
  }

  create() {
    window.addEventListener('five-people:sound-changed', this.soundChanged);
    this.createFloor();
    this.createRoomFrame();
    for (const object of this.objects.values()) {
      this.createObject(object);
    }
    for (const agent of this.initialSnapshot.agents) {
      this.createAgent(agent.id, agent.name);
    }
    this.drawEnvironment();
    this.createSceneOverlays();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.resizeCamera, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.onShutdown, this);
    this.resizeCamera(this.scale.gameSize);
  }

  async playReplay(events: readonly unknown[]) {
    const validatedEvents = validatePublicReplay(this.initialSnapshot, events);
    for (const event of validatedEvents) {
      await this.applyPublicEvent(event);
    }
  }

  async applyPublicEvent(value: unknown, instant = false) {
    const event = PublicWorldEventSchema.parse(value);
    if (
      event.episodeId !== this.initialSnapshot.episodeId ||
      event.sequence !== this.sequence + 1
    ) {
      throw new Error('Public event does not follow the current room state');
    }
    this.playPublicEventSound(event);

    if (
      event.type === 'action.applied' ||
      event.type === 'agent.action_hidden' ||
      event.type === 'world.context_changed'
    ) {
      for (const update of event.payload.characterUpdates ?? []) {
        const agent = this.initialSnapshot.agents.find(
          (candidate) => candidate.id === update.agentId,
        );
        if (agent) agent.condition = update.condition;
        this.agentMoods.set(update.agentId, getCharacterMood(update.condition));
        this.setAgentStatus(
          update.agentId,
          this.agentStatuses.get(update.agentId) ?? 'idle',
        );
      }
    }
    switch (event.type) {
      case 'action.applied':
        if (event.payload.environment) {
          this.environment = structuredClone(event.payload.environment);
          this.drawEnvironment();
        }
        await this.applyAction(event, instant);
        break;
      case 'agent.action_hidden':
      case 'root.intervention':
        break;
      case 'world.context_changed':
        for (const change of event.payload.changes ?? [event.payload.change])
          this.applySceneChange(change);
        break;
      case 'agent.status_changed':
        this.setAgentStatus(event.payload.agentId, event.payload.status);
        break;
      case 'world.object_added':
        this.addObject(event.payload.object);
        break;
      case 'world.object_removed':
        this.removeObject(event.payload.objectId);
        break;
      case 'world.weather_changed':
        this.environment.weather = event.payload.weather;
        this.drawEnvironment();
        break;
    }
    this.sequence = event.sequence;
    if (this.inspectedAgent) this.showCharacterRecap(this.inspectedAgent);
  }

  private createFloor() {
    const style = getRoomStyle(this.initialSnapshot.map.id);
    const texture = `${FLOOR_TEXTURE}-${this.initialSnapshot.map.id}`;
    const tile = this.makeGraphics();
    tile.fillStyle(style.floor);
    tile.fillRect(0, 0, ROOM_TILE_SIZE, ROOM_TILE_SIZE);
    tile.fillStyle(style.light);
    if (style.pattern === 'plank') {
      tile.fillRect(0, 1, 32, 7);
      tile.fillRect(0, 17, 32, 7);
    } else {
      tile.fillRect(0, 0, 16, 16);
      if (style.pattern === 'checker') tile.fillRect(16, 16, 16, 16);
    }
    tile.fillStyle(style.shade);
    if (style.pattern === 'plank') tile.fillRect(0, 15, 32, 2);
    else if (style.pattern === 'tile') tile.fillRect(20, 20, 8, 8);
    tile.lineStyle(1, style.line);
    tile.strokeRect(0.5, 0.5, ROOM_TILE_SIZE - 1, ROOM_TILE_SIZE - 1);
    if (!this.textures.exists(texture))
      tile.generateTexture(texture, ROOM_TILE_SIZE, ROOM_TILE_SIZE);
    tile.destroy();

    this.add
      .tileSprite(
        0,
        0,
        this.initialSnapshot.map.width * ROOM_TILE_SIZE,
        this.initialSnapshot.map.height * ROOM_TILE_SIZE,
        texture,
      )
      .setOrigin(0)
      .setDepth(0);
  }

  private createRoomFrame() {
    const width = this.initialSnapshot.map.width * ROOM_TILE_SIZE;
    const height = this.initialSnapshot.map.height * ROOM_TILE_SIZE;
    const style = getRoomStyle(this.initialSnapshot.map.id);
    const frame = this.add.graphics().setDepth(2);
    frame.fillStyle(style.wall);
    frame.fillRect(0, 0, width, 8);
    frame.fillRect(0, 0, 8, height);
    frame.fillRect(width - 8, 0, 8, height);
    frame.fillRect(0, height - 8, width, 8);
    frame.fillStyle(style.trim);
    frame.fillRect(8, 8, width - 16, 3);
    this.add
      .text(
        width / 2,
        13,
        this.initialSnapshot.map.id.replace(
          /^room-(office|cafe|studio|library|workshop)-[0-2]$/,
          'the $1',
        ),
        {
          fontFamily: 'monospace',
          fontSize: '10px',
          color: '#f4e9d2',
        },
      )
      .setOrigin(0.5, 0)
      .setDepth(3);
  }

  private createObject(object: MapObject) {
    if (this.inspectedObject === object.id) this.hideCharacterRecap();
    this.objectSprites.get(object.id)?.destroy();
    const container = this.add
      .container(
        this.tileCenter(object.position.x),
        this.tileCenter(object.position.y),
      )
      .setDepth(this.tileCenter(object.position.y) + 2);
    container.setInteractive({
      hitArea: new Phaser.Geom.Rectangle(-16, -16, 32, 32),
      hitAreaCallback: Phaser.Geom.Rectangle.Contains,
      useHandCursor: true,
    });
    container.on('pointerover', () => this.showObjectRecap(object.id));
    container.on('pointerdown', () => this.showObjectRecap(object.id));
    container.on('pointerout', () => {
      if (this.inspectedObject === object.id) this.scheduleRecapDismissal();
    });
    const graphic = this.add.graphics();
    const draw = (
      color: number,
      x: number,
      y: number,
      width: number,
      height: number,
    ) => {
      graphic.fillStyle(color);
      graphic.fillRect(x, y, width, height);
    };

    switch (object.kind) {
      case 'desk':
      case 'table':
        draw(ROOM_COLORS.ink, -13, -8, 26, 16);
        draw(ROOM_COLORS.wood, -12, -9, 24, 11);
        draw(ROOM_COLORS.furniture, -10, 2, 3, 9);
        draw(ROOM_COLORS.furniture, 7, 2, 3, 9);
        break;
      case 'chair':
        draw(ROOM_COLORS.ink, -8, -9, 16, 17);
        draw(ROOM_COLORS.furniture, -7, -8, 14, 8);
        draw(ROOM_COLORS.wood, -7, 1, 14, 5);
        draw(ROOM_COLORS.furniture, -5, 6, 3, 5);
        draw(ROOM_COLORS.furniture, 3, 6, 3, 5);
        break;
      case 'door':
        draw(ROOM_COLORS.ink, -8, -15, 16, 30);
        draw(0x9b744e, -6, -13, 12, 26);
        draw(0xe4c56a, 3, 0, 2, 2);
        break;
      case 'bed':
        draw(ROOM_COLORS.ink, -14, -10, 28, 21);
        draw(0x8e6274, -12, -8, 24, 16);
        draw(0xf0e3c9, -11, -7, 8, 6);
        break;
      case 'phone':
        draw(ROOM_COLORS.ink, -7, -11, 14, 22);
        draw(0x738fa0, -5, -8, 10, 13);
        draw(0xe4c56a, -1, 7, 2, 2);
        break;
      case 'plant':
        draw(ROOM_COLORS.ink, -8, 4, 16, 10);
        draw(0xa5654d, -6, 5, 12, 7);
        draw(ROOM_COLORS.green, -4, -8, 8, 14);
        draw(0x5a9666, -11, -4, 8, 8);
        draw(0x5a9666, 3, -6, 8, 8);
        break;
      case 'dog':
        draw(ROOM_COLORS.ink, -13, -3, 24, 13);
        draw(0xbb8352, -11, -7, 17, 15);
        draw(0xbb8352, 4, -11, 10, 12);
        draw(0x70472e, 3, -12, 4, 9);
        draw(0x70472e, -14, -9, 3, 10);
        draw(0x70472e, -8, 7, 4, 5);
        draw(0x70472e, 6, 7, 4, 5);
        draw(ROOM_COLORS.ink, 10, -8, 2, 2);
        draw(0xf0d2a7, 10, -4, 5, 3);
        break;
      case 'cat':
        draw(ROOM_COLORS.ink, -11, -2, 20, 13);
        draw(0xa6a39d, -9, -6, 16, 13);
        draw(0xa6a39d, 3, -11, 10, 11);
        draw(0x777671, 3, -14, 3, 5);
        draw(0x777671, 10, -14, 3, 5);
        draw(0x777671, -14, -11, 3, 12);
        draw(ROOM_COLORS.ink, 10, -8, 2, 2);
        break;
      case 'person':
        draw(ROOM_COLORS.ink, -7, -15, 14, 29);
        draw(0x544136, -6, -14, 12, 5);
        draw(0xe0b28a, -5, -10, 10, 8);
        draw(0x69969a, -6, -1, 12, 10);
        draw(0x374b5c, -5, 9, 4, 5);
        draw(0x374b5c, 1, 9, 4, 5);
        break;
      case 'bird':
        draw(ROOM_COLORS.ink, -9, -4, 18, 10);
        draw(0x668fb3, -7, -7, 12, 10);
        draw(0xdde7ed, 4, -5, 5, 5);
        draw(ROOM_COLORS.ink, 9, -4, 2, 2);
        draw(0xe2ad58, 11, -2, 5, 3);
        break;
      case 'rabbit':
        draw(ROOM_COLORS.ink, -10, -2, 20, 11);
        draw(0xd8d2c4, -8, -5, 15, 12);
        draw(0xd8d2c4, -6, -13, 4, 9);
        draw(0xd8d2c4, 1, -13, 4, 9);
        draw(ROOM_COLORS.ink, 8, -4, 2, 2);
        break;
      case 'cow':
        draw(ROOM_COLORS.ink, -13, -9, 24, 19);
        draw(0xeee9db, -11, -8, 20, 15);
        draw(0x544d4b, -9, -6, 6, 5);
        draw(0x544d4b, -1, 0, 5, 6);
        draw(0x544d4b, -9, 7, 4, 5);
        draw(0x544d4b, 5, 7, 4, 5);
        draw(0xeee9db, 6, -12, 9, 11);
        draw(0xada598, 6, -14, 3, 3);
        draw(0xada598, 12, -14, 3, 3);
        draw(ROOM_COLORS.ink, 11, -9, 2, 2);
        draw(0xd79c9c, 10, -4, 6, 4);
        break;
      case 'horse':
      case 'sheep':
      case 'pig':
      case 'goat':
      case 'fox':
      case 'elephant':
      case 'lion':
      case 'tiger':
      case 'bear':
      case 'monkey':
      case 'deer':
      case 'animal': {
        const coat = {
          horse: 0x9b6849,
          sheep: 0xe9e3d3,
          pig: 0xe8a9a8,
          goat: 0xb9a68b,
          fox: 0xd87e3f,
          elephant: 0x9aa8a6,
          lion: 0xd5a754,
          tiger: 0xe19748,
          bear: 0x80563c,
          monkey: 0x9b714d,
          deer: 0xbb8b5a,
          animal: 0xa2a58a,
        }[object.kind];
        draw(ROOM_COLORS.ink, -13, -7, 23, 18);
        draw(coat, -11, -9, 19, 16);
        draw(coat, 6, -11, 9, 12);
        draw(ROOM_COLORS.ink, -9, 7, 4, 5);
        draw(ROOM_COLORS.ink, 5, 7, 4, 5);
        draw(ROOM_COLORS.ink, 11, -8, 2, 2);
        if (object.kind === 'elephant') {
          draw(coat, 12, -3, 4, 10);
          draw(0x7d8d8a, 4, -10, 5, 8);
        } else if (object.kind === 'sheep') {
          draw(0xfaf5e9, -10, -11, 6, 5);
          draw(0xfaf5e9, -3, -12, 7, 6);
        } else if (object.kind === 'pig') {
          draw(0xc87e80, 11, -3, 5, 4);
        } else if (object.kind === 'goat' || object.kind === 'deer') {
          draw(0xe4d0a6, 6, -15, 2, 5);
          draw(0xe4d0a6, 12, -15, 2, 5);
          if (object.kind === 'deer') {
            draw(0xe4d0a6, 4, -15, 4, 2);
            draw(0xe4d0a6, 12, -15, 4, 2);
          }
        } else if (object.kind === 'tiger') {
          draw(ROOM_COLORS.ink, -7, -8, 2, 11);
          draw(ROOM_COLORS.ink, -1, -8, 2, 11);
          draw(ROOM_COLORS.ink, 4, -7, 2, 9);
        } else if (object.kind === 'lion') {
          draw(0x9e6d37, 4, -12, 4, 13);
        } else if (object.kind === 'fox') {
          draw(coat, -15, -12, 5, 9);
          draw(0xf1dfc4, -15, -13, 4, 3);
          draw(coat, 7, -14, 3, 4);
        } else if (object.kind === 'horse') {
          draw(0x513b33, 5, -12, 3, 10);
          draw(0x513b33, -14, -8, 3, 9);
        } else if (object.kind === 'bear') {
          draw(coat, 6, -14, 4, 4);
          draw(coat, 12, -14, 4, 4);
        } else if (object.kind === 'monkey') {
          draw(0xe3bd8f, 9, -5, 6, 4);
          draw(coat, -15, -13, 3, 12);
        } else {
          draw(coat, 7, -14, 3, 4);
        }
        break;
      }
      case 'chicken':
      case 'duck':
      case 'penguin': {
        const body =
          object.kind === 'chicken'
            ? 0xeee7d7
            : object.kind === 'duck'
              ? 0xd9d3a9
              : 0x414d5a;
        draw(ROOM_COLORS.ink, -9, -7, 17, 18);
        draw(body, -7, -8, 14, 16);
        draw(body, 3, -12, 8, 8);
        draw(0xe7ad53, 9, -6, 6, 3);
        draw(ROOM_COLORS.ink, 7, -10, 2, 2);
        draw(0xe7ad53, -5, 8, 3, 4);
        draw(0xe7ad53, 3, 8, 3, 4);
        if (object.kind === 'penguin') draw(0xf1e8d5, -3, -4, 7, 10);
        if (object.kind === 'chicken') draw(0xc95c4e, 3, -15, 5, 4);
        break;
      }
      case 'turtle':
        draw(ROOM_COLORS.ink, -11, -5, 20, 13);
        draw(0x5c8060, -9, -7, 16, 11);
        draw(0x97ad73, -6, -5, 10, 6);
        draw(0x739369, 7, -4, 6, 6);
        draw(ROOM_COLORS.ink, 11, -3, 2, 2);
        draw(0x739369, -8, 6, 4, 4);
        draw(0x739369, 4, 6, 4, 4);
        break;
      case 'frog':
        draw(ROOM_COLORS.ink, -10, -5, 20, 13);
        draw(0x75a862, -8, -7, 16, 13);
        draw(0x75a862, -8, -10, 5, 5);
        draw(0x75a862, 3, -10, 5, 5);
        draw(ROOM_COLORS.ink, -6, -8, 2, 2);
        draw(ROOM_COLORS.ink, 5, -8, 2, 2);
        draw(0xc6d991, -4, 1, 8, 3);
        break;
      case 'child':
        draw(ROOM_COLORS.ink, -6, -12, 12, 24);
        draw(0xf0b58c, -5, -9, 10, 8);
        draw(0x7ea66c, -5, 0, 10, 9);
        draw(0x5b4a41, -5, -12, 10, 4);
        draw(0x354f68, -4, 9, 3, 5);
        draw(0x354f68, 1, 9, 3, 5);
        break;
      case 'worker':
        draw(ROOM_COLORS.ink, -7, -15, 14, 29);
        draw(0xf0b58c, -5, -10, 10, 8);
        draw(0xd9a84b, -6, -1, 12, 10);
        draw(0x7a5c43, -6, -13, 12, 4);
        draw(0x42586a, -5, 9, 4, 5);
        draw(0x42586a, 1, 9, 4, 5);
        break;
      case 'box':
        draw(ROOM_COLORS.ink, -12, -9, 24, 19);
        draw(0xbb8b55, -10, -7, 20, 15);
        draw(0xe6bf80, -1, -7, 3, 15);
        break;
      case 'book':
        draw(ROOM_COLORS.ink, -10, -8, 20, 16);
        draw(0x9d5260, -9, -7, 18, 12);
        draw(0xe9dec6, -7, 5, 15, 2);
        break;
      case 'computer':
        draw(ROOM_COLORS.ink, -12, -11, 24, 17);
        draw(0x7ca9b7, -10, -9, 20, 12);
        draw(ROOM_COLORS.ink, -3, 6, 6, 4);
        draw(ROOM_COLORS.ink, -8, 10, 16, 3);
        break;
      case 'cup':
        draw(ROOM_COLORS.ink, -7, -7, 14, 14);
        draw(0xf2e5cf, -5, -6, 10, 11);
        draw(ROOM_COLORS.ink, 6, -5, 5, 7);
        draw(0xf2e5cf, 7, -3, 2, 3);
        break;
      case 'lamp':
        draw(ROOM_COLORS.ink, -2, -4, 4, 15);
        draw(ROOM_COLORS.ink, -8, -14, 16, 10);
        draw(0xffdf8b, -6, -12, 12, 6);
        draw(ROOM_COLORS.ink, -7, 10, 14, 3);
        break;
      case 'ball':
        draw(ROOM_COLORS.ink, -8, -8, 16, 16);
        draw(0xf1775f, -6, -6, 12, 12);
        draw(0xf7dfb0, -1, -6, 3, 12);
        break;
      case 'bicycle':
        draw(ROOM_COLORS.ink, -14, 3, 28, 3);
        draw(ROOM_COLORS.ink, -12, -8, 24, 16);
        draw(0x91a3ae, -10, -6, 20, 12);
        draw(ROOM_COLORS.ink, -14, -12, 5, 5);
        draw(ROOM_COLORS.ink, 9, -12, 5, 5);
        break;
      case 'cactus':
        draw(ROOM_COLORS.ink, -9, -12, 18, 24);
        draw(0x4f9662, -5, -10, 10, 20);
        draw(0x4f9662, -10, -3, 6, 8);
        draw(0x4f9662, 4, 0, 6, 8);
        break;
      case 'small-plant':
        draw(ROOM_COLORS.ink, -8, 2, 16, 12);
        draw(0x9a674b, -6, 4, 12, 8);
        draw(ROOM_COLORS.green, -3, -10, 6, 14);
        draw(0x5a9666, -8, -5, 6, 8);
        draw(0x5a9666, 2, -7, 6, 8);
        break;
      case 'tall-plant':
        draw(ROOM_COLORS.ink, -10, 5, 20, 9);
        draw(0x9a674b, -7, 7, 14, 7);
        draw(ROOM_COLORS.green, -3, -15, 6, 22);
        draw(0x5a9666, -10, -8, 8, 10);
        draw(0x5a9666, 2, -11, 8, 10);
        break;
      case 'flower-pot':
        draw(ROOM_COLORS.ink, -10, 1, 20, 14);
        draw(0xc18a58, -8, 3, 16, 10);
        draw(0xdbe6a3, -7, -8, 5, 5);
        draw(0xe78d93, -1, -11, 6, 6);
        draw(0x8eb7cf, 5, -7, 5, 5);
        break;
      case 'shelf':
        draw(ROOM_COLORS.ink, -13, -14, 26, 28);
        draw(0x9c704b, -11, -12, 22, 24);
        draw(ROOM_COLORS.ink, -11, -4, 22, 3);
        draw(0x6f8f9f, -8, -10, 5, 5);
        draw(0xb8a76e, 2, 0, 7, 4);
        break;
      case 'cabinet':
        draw(ROOM_COLORS.ink, -12, -14, 24, 28);
        draw(0x9c704b, -10, -12, 20, 24);
        draw(ROOM_COLORS.ink, 0, -10, 2, 20);
        draw(ROOM_COLORS.ink, -7, 0, 3, 3);
        draw(ROOM_COLORS.ink, 5, 0, 3, 3);
        break;
      case 'rug':
        draw(ROOM_COLORS.ink, -16, -8, 32, 16);
        draw(0x8e789f, -14, -6, 28, 12);
        draw(0xd8c78b, -10, -2, 20, 4);
        break;
      case 'armchair':
      case 'sofa':
      case 'couch':
      case 'ottoman':
        draw(ROOM_COLORS.ink, -15, -8, 30, 18);
        draw(0x7a8491, -13, -6, 26, 14);
        draw(ROOM_COLORS.furniture, -11, 6, 22, 4);
        draw(ROOM_COLORS.wood, -13, 9, 3, 5);
        draw(ROOM_COLORS.wood, 10, 9, 3, 5);
        break;
      case 'stool':
      case 'bench':
        draw(ROOM_COLORS.ink, -13, -5, 26, 10);
        draw(ROOM_COLORS.wood, -11, -4, 22, 7);
        draw(ROOM_COLORS.furniture, -8, 3, 3, 8);
        draw(ROOM_COLORS.furniture, 5, 3, 3, 8);
        break;
      case 'swing':
        draw(ROOM_COLORS.ink, -13, -15, 26, 3);
        draw(ROOM_COLORS.wood, -9, -11, 18, 4);
        draw(ROOM_COLORS.furniture, -7, -7, 3, 13);
        draw(ROOM_COLORS.furniture, 4, -7, 3, 13);
        break;
      case 'cushion':
        draw(ROOM_COLORS.ink, -11, -7, 22, 14);
        draw(0xb98970, -9, -5, 18, 10);
        draw(0xe2b996, -5, -3, 10, 6);
        break;
      case 'tv':
      case 'arcade-machine':
        draw(ROOM_COLORS.ink, -13, -13, 26, 23);
        draw(0x738fa0, -10, -10, 20, 14);
        draw(0xe4c56a, -2, 6, 4, 3);
        draw(ROOM_COLORS.furniture, -8, 10, 16, 3);
        break;
      case 'radio':
      case 'speaker':
      case 'clock':
        draw(ROOM_COLORS.ink, -10, -10, 20, 20);
        draw(0x738fa0, -8, -8, 16, 16);
        draw(0xe4c56a, -2, -2, 4, 4);
        break;
      case 'fan':
      case 'air-conditioner':
        draw(ROOM_COLORS.ink, -12, -11, 24, 22);
        draw(0x89a9b4, -10, -9, 20, 18);
        draw(ROOM_COLORS.ink, -2, -2, 4, 4);
        break;
      case 'window':
        draw(ROOM_COLORS.ink, -13, -14, 26, 28);
        draw(0x86b6c7, -10, -11, 20, 22);
        draw(ROOM_COLORS.ink, -1, -11, 2, 22);
        draw(ROOM_COLORS.ink, -10, 0, 20, 2);
        break;
      case 'refrigerator':
      case 'washing-machine':
      case 'dryer':
      case 'vending-machine':
      case 'locker':
        draw(ROOM_COLORS.ink, -12, -15, 24, 30);
        draw(0x98a3a6, -10, -13, 20, 26);
        draw(ROOM_COLORS.ink, -7, -10, 3, 3);
        draw(ROOM_COLORS.ink, 5, -10, 3, 3);
        break;
      case 'oven':
      case 'stove':
      case 'microwave':
      case 'coffee-machine':
      case 'kettle':
      case 'toaster':
        draw(ROOM_COLORS.ink, -12, -10, 24, 20);
        draw(0x73828a, -10, -8, 20, 16);
        draw(0xe4c56a, -7, -5, 5, 3);
        draw(0xe4c56a, 2, -5, 5, 3);
        break;
      case 'sink':
        draw(ROOM_COLORS.ink, -13, -9, 26, 18);
        draw(0x9eb6b8, -11, -7, 22, 10);
        draw(ROOM_COLORS.ink, -2, -12, 4, 7);
        break;
      case 'toilet':
      case 'shower':
      case 'bathtub':
        draw(ROOM_COLORS.ink, -14, -10, 28, 20);
        draw(0xe5ece8, -12, -8, 24, 16);
        draw(0x86b6c7, -9, -5, 18, 9);
        break;
      case 'treadmill':
        draw(ROOM_COLORS.ink, -15, -10, 30, 20);
        draw(0x737d84, -13, -8, 26, 12);
        draw(ROOM_COLORS.furniture, -11, 4, 22, 4);
        draw(ROOM_COLORS.ink, -12, -15, 3, 20);
        break;
      case 'weights':
      case 'punching-bag':
      case 'yoga-mat':
      case 'dartboard':
        draw(ROOM_COLORS.ink, -14, -12, 28, 24);
        draw(0x8a9197, -12, -10, 24, 20);
        draw(0xe4c56a, -5, -5, 10, 10);
        break;
      case 'piano':
      case 'guitar':
      case 'drums':
        draw(ROOM_COLORS.ink, -15, -10, 30, 20);
        draw(ROOM_COLORS.wood, -13, -8, 26, 16);
        draw(0xe4c56a, -8, -5, 16, 4);
        break;
      case 'bookshelf':
        draw(ROOM_COLORS.ink, -13, -14, 26, 28);
        draw(0x9c704b, -11, -12, 22, 24);
        draw(ROOM_COLORS.ink, -11, -4, 22, 3);
        draw(0x6f8f9f, -8, -10, 5, 5);
        draw(0xb8a76e, 2, 0, 7, 4);
        break;
      case 'whiteboard':
        draw(ROOM_COLORS.ink, -16, -12, 32, 24);
        draw(0xe5ece8, -14, -10, 28, 20);
        draw(ROOM_COLORS.ink, -10, -6, 14, 2);
        break;
      case 'printer':
        draw(ROOM_COLORS.ink, -12, -11, 24, 22);
        draw(0x929d9f, -10, -9, 20, 15);
        draw(0xe4e1d3, -7, 7, 14, 5);
        break;
      case 'fireplace':
        draw(ROOM_COLORS.ink, -15, -15, 30, 30);
        draw(0x9b744e, -13, -13, 26, 26);
        draw(ROOM_COLORS.ink, -8, -2, 16, 15);
        draw(0xe28b55, -5, 2, 10, 10);
        break;
      case 'fountain':
        draw(ROOM_COLORS.ink, -13, -10, 26, 20);
        draw(0x86b6c7, -11, -8, 22, 16);
        draw(0xe5ece8, -3, -13, 6, 12);
        break;
      case 'power-switch':
        draw(ROOM_COLORS.ink, -10, -13, 20, 26);
        draw(0x929d9f, -8, -11, 16, 22);
        draw(0xe4c56a, -2, -7, 4, 14);
        draw(0x496a58, 2, -7, 4, 4);
        break;
      case 'extinguisher':
        draw(ROOM_COLORS.ink, -7, -13, 14, 26);
        draw(0xc74f43, -5, -10, 10, 20);
        draw(ROOM_COLORS.ink, -3, -15, 6, 4);
        draw(ROOM_COLORS.ink, 4, -13, 7, 3);
        draw(0xe4e1d3, -3, -5, 6, 5);
        break;
      case 'trash-can':
      case 'umbrella':
        draw(ROOM_COLORS.ink, -9, -13, 18, 26);
        draw(0x6f7a80, -7, -10, 14, 22);
        draw(0xe4c56a, -2, -11, 4, 4);
        break;
      case 'other':
        draw(ROOM_COLORS.ink, -11, -9, 22, 19);
        draw(0x87908a, -9, -7, 18, 14);
        break;
    }
    container.add(graphic);
    if (isSceneCharacterKind(object.kind)) {
      container.add(
        this.add
          .text(
            0,
            -18,
            object.kind === 'person' ? 'VISITOR' : object.kind.toUpperCase(),
            {
              fontFamily: 'monospace',
              fontSize: '9px',
              color: '#fff8e6',
              stroke: '#282b35',
              strokeThickness: 3,
            },
          )
          .setOrigin(0.5, 1),
      );
    }
    this.objectSprites.set(object.id, container);
  }

  private createAgent(agentId: string, name: string) {
    const paletteIndex = this.paletteIndex(agentId);
    const palette = CHARACTER_COLORS[paletteIndex] ?? CHARACTER_COLORS[0];
    if (!palette) return;

    for (const mood of MOODS) {
      const frameKeys = [
        `agent-${agentId}-${mood}-a`,
        `agent-${agentId}-${mood}-b`,
      ];
      frameKeys.forEach((frameKey, index) => {
        const art = this.makeGraphics();
        this.drawCharacter(art, palette, index, mood);
        art.generateTexture(frameKey, 32, 48);
        art.destroy();
      });
      this.anims.create({
        key: `agent-${agentId}-${mood}-walk`,
        frames: frameKeys.map((key) => ({ key })),
        frameRate: 7,
        repeat: -1,
      });
    }

    const position = this.agentPositions.get(agentId);
    if (!position) throw new Error(`Missing initial position for ${agentId}`);
    const sprite = this.add
      .sprite(
        this.tileCenter(position.x),
        this.tileCenter(position.y) + 6,
        `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-a`,
      )
      .setOrigin(0.5, 1)
      .setDepth(this.tileCenter(position.y) + 12);
    const nameLabel = this.add
      .text(sprite.x, sprite.y + 6, name, {
        fontFamily: 'monospace',
        fontSize: '10px',
        color: '#fff8e6',
        stroke: '#282b35',
        strokeThickness: 3,
      })
      .setOrigin(0.5, 0)
      .setDepth(LABEL_DEPTH);
    const moodLabel = this.add
      .text(sprite.x, sprite.y - 48, '', {
        fontFamily: 'monospace',
        fontSize: '10px',
        fontStyle: 'bold',
        backgroundColor: '#282b35',
        padding: { x: 2, y: 1 },
      })
      .setOrigin(0.5, 1)
      .setDepth(LABEL_DEPTH);
    this.agents.set(agentId, { sprite, name: nameLabel, mood: moodLabel });
    for (const target of [sprite, nameLabel]) {
      target.setInteractive({ useHandCursor: true });
      target.on('pointerover', () => {
        this.showCharacterRecap(agentId);
        this.onInspectAgent?.(agentId);
      });
      target.on('pointerdown', () => {
        this.showCharacterRecap(agentId);
        this.onInspectAgent?.(agentId);
      });
      target.on('pointerout', () => {
        if (this.inspectedAgent === agentId) this.scheduleRecapDismissal();
      });
    }
    this.setAgentStatus(agentId, this.agentStatuses.get(agentId) ?? 'idle');
  }

  private drawCharacter(
    art: Phaser.GameObjects.Graphics,
    palette: { hair: number; skin: number; clothes: number },
    frame: number,
    mood: CharacterMood,
  ) {
    const pixel = 2;
    const draw = (
      color: number,
      x: number,
      y: number,
      width: number,
      height: number,
    ) => {
      art.fillStyle(color);
      art.fillRect(x * pixel, y * pixel, width * pixel, height * pixel);
    };

    draw(palette.hair, 3, 1, 10, 5);
    draw(palette.skin, 3, 3, 10, 7);
    draw(ROOM_COLORS.ink, 5, 5, 1, 1);
    draw(ROOM_COLORS.ink, 10, 5, 1, 1);
    if (mood === 'calm') draw(ROOM_COLORS.ink, 7, 8, 2, 1);
    if (mood === 'positive') {
      draw(ROOM_COLORS.ink, 6, 7, 1, 1);
      draw(ROOM_COLORS.ink, 7, 8, 2, 1);
      draw(ROOM_COLORS.ink, 9, 7, 1, 1);
    }
    if (mood === 'hopeful') {
      draw(ROOM_COLORS.ink, 6, 7, 1, 1);
      draw(ROOM_COLORS.ink, 7, 8, 3, 1);
      draw(ROOM_COLORS.ink, 10, 7, 1, 1);
    }
    if (mood === 'joyful' || mood === 'excited') {
      draw(ROOM_COLORS.ink, 5, 7, 1, 1);
      draw(ROOM_COLORS.ink, 10, 7, 1, 1);
      draw(ROOM_COLORS.ink, 7, 8, 3, 2);
      draw(palette.skin, 8, 9, 1, 1);
    }
    if (mood === 'low') {
      draw(ROOM_COLORS.ink, 7, 7, 2, 1);
      draw(ROOM_COLORS.ink, 6, 8, 1, 1);
      draw(ROOM_COLORS.ink, 9, 8, 1, 1);
    }
    if (mood === 'sad' || mood === 'distressed') {
      draw(ROOM_COLORS.ink, 5, 6, 2, 1);
      draw(ROOM_COLORS.ink, 9, 6, 2, 1);
      draw(ROOM_COLORS.ink, 7, 9, 2, 1);
    }
    if (mood === 'tense') {
      draw(ROOM_COLORS.ink, 4, 4, 2, 1);
      draw(ROOM_COLORS.ink, 10, 4, 2, 1);
      draw(ROOM_COLORS.ink, 7, 8, 2, 1);
    }
    if (mood === 'anxious') {
      draw(ROOM_COLORS.ink, 4, 5, 3, 1);
      draw(ROOM_COLORS.ink, 9, 5, 3, 1);
      draw(ROOM_COLORS.ink, 6, 8, 4, 1);
    }
    if (mood === 'alert') {
      draw(ROOM_COLORS.ink, 7, 7, 2, 2);
      draw(palette.skin, 8, 8, 1, 1);
    }
    draw(palette.clothes, 4, 10, 8, 5);
    draw(ROOM_COLORS.ink, 3, 10, 2, 5);
    draw(ROOM_COLORS.ink, 11, 10, 2, 5);
    draw(ROOM_COLORS.ink, 5, 15, 3, frame === 0 ? 3 : 2);
    draw(ROOM_COLORS.ink, 9, 15, 3, frame === 1 ? 3 : 2);
    draw(0xe4c56a, 5, 10, 1, 1);
  }

  private createSceneOverlays() {
    const parent = this.game.canvas.parentElement;
    if (!parent) throw new Error('Room canvas has no container');
    this.subtitle = document.createElement('p');
    this.subtitle.className = 'room-subtitles';
    this.subtitle.setAttribute('role', 'status');
    this.subtitle.textContent = 'Dialogue will appear here.';
    this.characterRecap = document.createElement('div');
    this.characterRecap.className = 'character-recap';
    this.characterRecap.setAttribute('role', 'tooltip');
    this.characterRecap.hidden = true;
    this.characterRecap.addEventListener('pointerenter', () =>
      this.recapDismissal?.remove(),
    );
    this.characterRecap.addEventListener('pointerleave', () =>
      this.hideCharacterRecap(),
    );
    this.speechBubble = document.createElement('div');
    this.speechBubble.className = 'character-speech';
    this.speechBubble.hidden = true;
    this.speechBubble.setAttribute('aria-hidden', 'true');
    parent.after(this.subtitle);
    parent.append(this.characterRecap, this.speechBubble);
    document.addEventListener('keydown', this.dismissRecapOnEscape);
    this.input.on(
      'pointerdown',
      (
        _pointer: Phaser.Input.Pointer,
        targets: Phaser.GameObjects.GameObject[],
      ) => {
        if (targets.length === 0) this.hideCharacterRecap();
      },
    );
  }

  private readonly dismissRecapOnEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape') this.hideCharacterRecap();
  };

  private hideCharacterRecap() {
    this.recapDismissal?.remove();
    this.inspectedAgent = undefined;
    this.inspectedObject = undefined;
    if (this.characterRecap) this.characterRecap.hidden = true;
  }

  private scheduleRecapDismissal() {
    this.recapDismissal?.remove();
    this.recapDismissal = this.time.delayedCall(150, () =>
      this.hideCharacterRecap(),
    );
  }

  private showCharacterRecap(agentId: string) {
    const recap = this.characterRecap;
    const agent = this.initialSnapshot.agents.find(
      (candidate) => candidate.id === agentId,
    );
    if (!recap || !agent) return;
    this.recapDismissal?.remove();
    this.inspectedAgent = agentId;
    this.inspectedObject = undefined;
    recap.className = 'character-recap';
    const name = document.createElement('strong');
    name.textContent = agent.name;
    const mood = document.createElement('p');
    mood.textContent = agent.condition
      ? `Mood: ${getCharacterMood(agent.condition)}`
      : 'Current mood unavailable.';
    const traits = document.createElement('p');
    traits.textContent = agent.narrative?.traits.join(' · ') ?? '';
    const history = document.createElement('p');
    history.textContent =
      agent.narrative?.history ?? 'Character recap is not available yet.';
    const thought = document.createElement('p');
    const thoughtLabel = document.createElement('strong');
    thoughtLabel.textContent = 'Public reflection: ';
    thought.append(
      thoughtLabel,
      document.createTextNode(
        agent.condition?.reflection
          ? `${describeReflection(agent.condition.reflection)} (recorded at event #${agent.condition.reflection.basedOnSequence})`
          : 'Not available yet.',
      ),
    );
    recap.replaceChildren(name, mood, traits, history, thought);
    recap.hidden = false;
    this.positionScenePanel(recap, agentId, true);
  }

  private showObjectRecap(objectId: string) {
    const recap = this.characterRecap;
    const object = this.objects.get(objectId);
    const sprite = this.objectSprites.get(objectId);
    if (!recap || !object || !sprite) return;
    this.recapDismissal?.remove();
    this.inspectedAgent = undefined;
    this.inspectedObject = objectId;
    recap.className = 'character-recap object-recap';
    const name = document.createElement('strong');
    const kind = object.kind === 'person' ? 'visitor' : object.kind;
    const label = kind === 'other' ? 'object' : kind.replaceAll('-', ' ');
    name.textContent = label.charAt(0).toUpperCase() + label.slice(1);
    recap.replaceChildren(name);
    recap.hidden = false;
    this.positionPanelAt(recap, sprite.x, sprite.y, 20);
  }

  private positionScenePanel(
    panel: HTMLDivElement,
    agentId: string,
    below = false,
  ) {
    const actor = this.requireAgent(agentId);
    this.positionPanelAt(panel, actor.sprite.x, actor.sprite.y, 64, below);
  }

  private positionPanelAt(
    panel: HTMLDivElement,
    worldX: number,
    worldY: number,
    aboveOffset: number,
    below = false,
  ) {
    const camera = this.cameras.main;
    const left = camera.midPoint.x - camera.width / (2 * camera.zoom);
    const top = camera.midPoint.y - camera.height / (2 * camera.zoom);
    const x = (worldX - left) * camera.zoom;
    const above =
      (worldY - aboveOffset - top) * camera.zoom - panel.offsetHeight - 8;
    const under = (worldY - top) * camera.zoom + 16;
    const preferredTop = below || above < 8 ? under : above;
    panel.style.left = `${Math.max(8, Math.min(this.scale.width - panel.offsetWidth - 8, x - panel.offsetWidth / 2))}px`;
    panel.style.top = `${Math.max(8, Math.min(this.scale.height - panel.offsetHeight - 8, preferredTop))}px`;
  }

  private async applyAction(
    event: Extract<PublicWorldEvent, { type: 'action.applied' }>,
    instant: boolean,
  ) {
    const { agentId, action } = event.payload;
    this.requireAgent(agentId);
    switch (action.type) {
      case 'MOVE_TO':
        this.setAgentStatus(agentId, 'moving');
        if (instant) this.setAgentPosition(agentId, action.position);
        else await this.moveAgent(agentId, action.position);
        break;
      case 'SPEAK':
        this.setAgentStatus(agentId, 'speaking');
        if (this.subtitle) {
          const actor = this.requireAgent(agentId);
          this.subtitle.textContent = `${actor.name.text}: ${formatSpeech(action.text, action.delivery)}`;
        }
        if (!instant)
          this.showSpeech(agentId, formatSpeech(action.text, action.delivery));
        break;
      case 'SIT': {
        const object = this.objects.get(action.objectId);
        if (!object)
          throw new Error(`Missing public object ${action.objectId}`);
        this.setAgentStatus(agentId, 'sitting');
        if (instant) this.setAgentPosition(agentId, object.position);
        else await this.moveAgent(agentId, object.position);
        break;
      }
      case 'SLEEP':
        this.setAgentStatus(agentId, 'sleeping');
        break;
      case 'INTERACT':
        await this.showInteraction(
          agentId,
          action.targetAgentId,
          action.interaction,
          instant,
        );
        break;
      case 'REACT':
        this.setAgentStatus(agentId, 'idle');
        if (!instant) {
          this.react(agentId, action.reaction);
          this.showActionCue(agentId, action.reaction.toUpperCase());
        }
        break;
      case 'USE_OBJECT': {
        const object = this.objects.get(action.objectId);
        if (!object)
          throw new Error(`Missing public object ${action.objectId}`);
        this.setAgentStatus(agentId, 'idle');
        if (!instant)
          this.showActionCue(
            agentId,
            `USES ${object.kind.toUpperCase()}`,
            object,
          );
        break;
      }
      case 'WAIT':
        this.setAgentStatus(agentId, 'idle');
        break;
    }
  }

  private async moveAgent(agentId: string, target: Position) {
    const actor = this.requireAgent(agentId);
    const start = this.agentPositions.get(agentId);
    if (!start) throw new Error(`Missing position for ${agentId}`);

    const blocked = [
      ...[...this.objects.values()]
        .filter(
          (object) =>
            object.kind !== 'door' &&
            (object.position.x !== target.x || object.position.y !== target.y),
        )
        .map((object) => object.position),
      ...[...this.agentPositions.entries()]
        .filter(([id]) => id !== agentId)
        .map(([, position]) => position),
    ];
    const path = findPresentationPath(
      this.initialSnapshot.map,
      start,
      target,
      blocked,
    );
    if (path.length === 0 || this.prefersReducedMotion()) {
      this.setAgentPosition(agentId, target);
      actor.sprite.stop();
      actor.sprite.setTexture(
        `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-a`,
      );
      return;
    }

    actor.sprite.play(
      `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-walk`,
    );
    for (const position of path) {
      await new Promise<void>((resolve) => {
        this.tweens.add({
          targets: actor.sprite,
          x: this.tileCenter(position.x),
          y: this.tileCenter(position.y) + 6,
          duration: movementStepDuration(path.length),
          onUpdate: () => {
            actor.sprite.setDepth(actor.sprite.y + 6);
            this.positionAgentLabels(actor);
          },
          onComplete: () => resolve(),
        });
      });
      this.agentPositions.set(agentId, { ...position });
    }
    actor.sprite.stop();
    actor.sprite.setTexture(
      `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-a`,
    );
    this.setAgentPosition(agentId, target);
  }

  private showSpeech(agentId: string, text: string) {
    const bubble = this.speechBubble;
    if (!bubble) return;
    const name = document.createElement('strong');
    name.textContent = this.requireAgent(agentId).name.text;
    const dialogue = document.createElement('p');
    dialogue.textContent = text;
    bubble.replaceChildren(name, dialogue);
    bubble.hidden = false;
    this.speakingAgent = agentId;
    this.positionScenePanel(bubble, agentId);
    this.speechDismissal?.remove(false);
    this.speechDismissal = this.time.delayedCall(
      speechPanelDuration(text.length),
      () => {
        bubble.hidden = true;
        this.speakingAgent = undefined;
        this.speechDismissal = undefined;
      },
    );
  }

  private react(
    agentId: string,
    reaction: 'happy' | 'sad' | 'angry' | 'surprised' | 'neutral',
  ) {
    const actor = this.requireAgent(agentId);
    const tint = {
      happy: 0xffe477,
      sad: 0x8fb8e8,
      angry: 0xf07868,
      surprised: 0xffbd70,
      neutral: 0xffffff,
    }[reaction];
    actor.sprite.setTint(tint);
    this.time.delayedCall(900, () => actor.sprite.clearTint());
  }

  private showActionCue(
    agentId: string,
    label: string,
    object?: MapObject,
    warning = false,
  ) {
    this.actionCue?.destroy();
    const actor = this.requireAgent(agentId);
    const cue = this.add.container(0, 0).setDepth(UI_DEPTH + 3);
    if (object) {
      const x = this.tileCenter(object.position.x);
      const y = this.tileCenter(object.position.y);
      const marker = this.add.graphics();
      marker.lineStyle(2, 0xffe083);
      marker.strokeRect(x - 16, y - 16, 32, 32);
      cue.add(marker);
    }
    cue.add(
      this.add
        .text(actor.sprite.x, Math.max(12, actor.sprite.y - 74), label, {
          fontFamily: 'monospace',
          fontSize: '10px',
          color: warning ? '#fff8e6' : '#282b35',
          backgroundColor: warning ? '#b54b45' : '#ffe49a',
          padding: { x: 4, y: 2 },
        })
        .setOrigin(0.5, 1),
    );
    this.actionCue = cue;
    this.time.delayedCall(1800, () => {
      cue.destroy();
      if (this.actionCue === cue) this.actionCue = undefined;
    });
  }

  private async showInteraction(
    initiatorId: string,
    targetId: string,
    interaction: SocialInteraction,
    instant: boolean,
  ) {
    const initiator = this.requireAgent(initiatorId);
    const target = this.requireAgent(targetId);
    this.setAgentStatus(initiatorId, 'idle');
    if (instant) return;

    const labels: Record<SocialInteraction, string> = {
      wave: 'WAVES TO',
      nod: 'NODS TO',
      point: 'POINTS TO',
      handshake: 'SHAKES HANDS WITH',
      'high-five': 'HIGH-FIVES',
      'fist-bump': 'FIST-BUMPS',
      'shoulder-pat': 'PATS',
      hug: 'HUGS',
      kiss: 'KISSES',
      push: 'PUSHES',
      slap: 'SLAPS',
      punch: 'PUNCHES',
      kick: 'KICKS',
    };
    const hostile = ['push', 'slap', 'punch', 'kick'].includes(interaction);
    this.showActionCue(
      initiatorId,
      `${labels[interaction]} ${target.name.text}`,
      undefined,
      hostile,
    );
    const paired = !['wave', 'nod', 'point'].includes(interaction);
    const middleX = (initiator.sprite.x + target.sprite.x) / 2;
    const middleY = Math.min(initiator.sprite.y, target.sprite.y) - 36;
    const emblem =
      interaction === 'hug' || interaction === 'kiss'
        ? this.add
            .text(middleX, middleY, '♥', {
              fontFamily: 'monospace',
              fontSize: '14px',
              color: '#ef7f9a',
              stroke: '#282b35',
              strokeThickness: 2,
            })
            .setOrigin(0.5)
            .setDepth(UI_DEPTH + 3)
        : undefined;

    if (this.prefersReducedMotion()) {
      if (emblem) this.time.delayedCall(1200, () => emblem.destroy());
      return;
    }

    const startInitiator = {
      x: initiator.sprite.x,
      y: initiator.sprite.y,
    };
    const startTarget = { x: target.sprite.x, y: target.sprite.y };
    const dx = startTarget.x - startInitiator.x;
    const dy = startTarget.y - startInitiator.y;
    const distance = Math.hypot(dx, dy) || 1;
    const endInitiator = paired
      ? {
          x: startInitiator.x + (dx / distance) * (hostile ? 4 : 8),
          y: startInitiator.y + (dy / distance) * (hostile ? 4 : 8),
        }
      : {
          x:
            startInitiator.x +
            (interaction === 'point' ? Math.sign(dx) * 4 : 0),
          y: startInitiator.y + (interaction === 'nod' ? 3 : -4),
        };
    const endTarget = paired
      ? {
          x: startTarget.x - (dx / distance) * (hostile ? 10 : 8),
          y: startTarget.y - (dy / distance) * (hostile ? 10 : 8),
        }
      : startTarget;
    if (paired) {
      initiator.sprite.setFlipX(dx < 0);
      target.sprite.setFlipX(dx > 0);
    }
    const tweenTo = (
      sprite: Phaser.GameObjects.Sprite,
      position: { x: number; y: number },
      duration: number,
      ease: string,
    ) =>
      new Promise<void>((resolve) => {
        this.tweens.add({
          targets: sprite,
          ...position,
          duration,
          ease,
          onUpdate: () => {
            this.positionAgentLabels(initiator);
            if (paired) this.positionAgentLabels(target);
          },
          onComplete: () => resolve(),
        });
      });

    await Promise.all([
      tweenTo(initiator.sprite, endInitiator, 180, 'Sine.easeOut'),
      ...(paired
        ? [tweenTo(target.sprite, endTarget, 180, 'Sine.easeOut')]
        : []),
    ]);
    await new Promise<void>((resolve) => {
      this.time.delayedCall(220, () => resolve());
    });
    await Promise.all([
      tweenTo(initiator.sprite, startInitiator, 180, 'Sine.easeIn'),
      ...(paired
        ? [tweenTo(target.sprite, startTarget, 180, 'Sine.easeIn')]
        : []),
    ]);
    initiator.sprite.setFlipX(false);
    target.sprite.setFlipX(false);
    this.positionAgentLabels(initiator);
    if (paired) this.positionAgentLabels(target);
    emblem?.destroy();
  }

  private setAgentStatus(agentId: string, status: AgentStatus) {
    const actor = this.requireAgent(agentId);
    this.agentStatuses.set(agentId, status);
    const mood = this.agentMoods.get(agentId);
    actor.mood.setVisible(mood !== undefined);
    if (mood)
      actor.mood.setText(mood.toUpperCase()).setColor(MOOD_COLORS[mood]);
    this.positionAgentLabels(actor);
    actor.sprite.setScale(1, status === 'sitting' ? 0.8 : 1);
    if (status === 'moving' && !this.prefersReducedMotion()) {
      actor.sprite
        .clearTint()
        .play(
          `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-walk`,
        );
      return;
    }

    actor.sprite.stop();
    actor.sprite.setTexture(
      `agent-${agentId}-${this.agentMoods.get(agentId) ?? 'calm'}-a`,
    );
    if (status === 'sleeping') actor.sprite.setTint(0x9ca9cf);
    else actor.sprite.clearTint();
  }

  private prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private setAgentPosition(agentId: string, position: Position) {
    const actor = this.requireAgent(agentId);
    this.agentPositions.set(agentId, { ...position });
    actor.sprite.setPosition(
      this.tileCenter(position.x),
      this.tileCenter(position.y) + 6,
    );
    this.positionAgentLabels(actor);
    actor.sprite.setDepth(actor.sprite.y + 6);
  }

  private positionAgentLabels(actor: {
    sprite: Phaser.GameObjects.Sprite;
    name: Phaser.GameObjects.Text;
    mood: Phaser.GameObjects.Text;
  }) {
    const camera = this.cameras.main;
    const scale = Math.max(1, 1 / camera.zoom);
    actor.name.setScale(scale);
    actor.mood.setScale(scale);
    const center = (this.initialSnapshot.map.width * ROOM_TILE_SIZE) / 2;
    const left = center - camera.width / (2 * camera.zoom);
    const right = center + camera.width / (2 * camera.zoom);
    const labelX = (label: Phaser.GameObjects.Text) =>
      Math.max(
        left + label.displayWidth / 2,
        Math.min(right - label.displayWidth / 2, actor.sprite.x),
      );
    actor.name.setPosition(labelX(actor.name), actor.sprite.y + 4 * scale);
    actor.mood.setPosition(labelX(actor.mood), actor.sprite.y - 48);
    if (this.characterRecap && this.inspectedAgent)
      this.positionScenePanel(this.characterRecap, this.inspectedAgent, true);
    if (this.speechBubble && this.speakingAgent)
      this.positionScenePanel(this.speechBubble, this.speakingAgent);
  }

  private addObject(object: MapObject) {
    this.objects.set(object.id, object);
    this.createObject(object);
  }

  private removeObject(objectId: string) {
    if (this.inspectedObject === objectId) this.hideCharacterRecap();
    this.objectSprites.get(objectId)?.destroy();
    this.objectSprites.delete(objectId);
    this.objects.delete(objectId);
  }

  private applySceneChange(change: SceneChange) {
    switch (change.type) {
      case 'fire':
        this.environment.fire = change.position;
        this.environment.smoke = change.smoke;
        break;
      case 'lighting':
        this.environment.lighting = change.lighting;
        break;
      case 'weather':
        this.environment.weather = change.weather;
        break;
      case 'add-object':
        this.addObject(change.object);
        break;
      case 'remove-object':
        this.removeObject(change.objectId);
        break;
    }
    this.drawEnvironment();
  }

  private drawEnvironment() {
    this.setWeather(this.environment.weather);
    this.sceneOverlay?.destroy();
    const graphics = this.add.graphics().setDepth(ENVIRONMENT_DEPTH);
    const width = this.initialSnapshot.map.width * ROOM_TILE_SIZE;
    const height = this.initialSnapshot.map.height * ROOM_TILE_SIZE;
    if (this.environment.lighting === 'outage') {
      graphics.fillStyle(0x171c30, 0.55);
      graphics.fillRect(0, 0, width, height);
    }
    if (this.environment.smoke) {
      graphics.fillStyle(0x5d6164, 0.35);
      graphics.fillRect(0, 0, width, height);
      graphics.fillStyle(0xb2b1a8, 0.25);
      for (let y = 16; y < height; y += 68) {
        for (let x = (y % 3) * 13; x < width; x += 96) {
          graphics.fillRect(x, y, 35, 7);
          graphics.fillRect(x + 10, y - 6, 24, 6);
        }
      }
    }
    const fire = this.environment.fire;
    if (fire) {
      const x = this.tileCenter(fire.x);
      const y = this.tileCenter(fire.y);
      graphics.fillStyle(0x672b27);
      graphics.fillRect(x - 19, y + 8, 38, 6);
      graphics.fillStyle(0xd94e28);
      graphics.fillRect(x - 16, y - 12, 32, 23);
      graphics.fillRect(x - 11, y - 22, 8, 12);
      graphics.fillRect(x + 5, y - 27, 8, 17);
      graphics.fillStyle(0xffa43a);
      graphics.fillRect(x - 10, y - 13, 8, 22);
      graphics.fillRect(x + 2, y - 20, 7, 29);
      graphics.fillStyle(0xffe083);
      graphics.fillRect(x - 4, y - 5, 8, 14);
    }
    if (this.environment.weather !== 'clear') {
      graphics.fillStyle(0xe4edf0, 0.45);
      for (let y = 12; y < height; y += 52) {
        for (let x = (y % 3) * 17; x < width; x += 64) {
          if (this.environment.weather === 'snow')
            graphics.fillRect(x, y, 4, 4);
          else graphics.fillRect(x, y, 2, 11);
        }
      }
    }
    this.sceneOverlay = graphics;
  }

  private setWeather(weather: 'clear' | 'rain' | 'storm' | 'snow') {
    this.weatherOverlay?.destroy();
    const overlayColors = {
      clear: undefined,
      rain: 0x577d9c,
      storm: 0x343b53,
      snow: 0xdde8ee,
    };
    const color = overlayColors[weather];
    if (color === undefined) {
      this.weatherOverlay = undefined;
      return;
    }
    this.weatherOverlay = this.add
      .rectangle(
        0,
        0,
        this.initialSnapshot.map.width * ROOM_TILE_SIZE,
        this.initialSnapshot.map.height * ROOM_TILE_SIZE,
        color,
        weather === 'storm' ? 0.24 : 0.13,
      )
      .setOrigin(0)
      .setDepth(ENVIRONMENT_DEPTH - 1);
  }

  private resizeCamera(gameSize: { width: number; height: number }) {
    const camera = this.cameras.main;
    camera.setZoom(
      getSceneCameraZoom(
        gameSize.width,
        gameSize.height,
        this.initialSnapshot.map.width,
        this.initialSnapshot.map.height,
      ),
    );
    camera.centerOn(
      (this.initialSnapshot.map.width * ROOM_TILE_SIZE) / 2,
      (this.initialSnapshot.map.height * ROOM_TILE_SIZE) / 2,
    );
    for (const actor of this.agents.values()) this.positionAgentLabels(actor);
    if (this.inspectedObject) this.showObjectRecap(this.inspectedObject);
  }

  private onShutdown() {
    this.scale.off(Phaser.Scale.Events.RESIZE, this.resizeCamera, this);
    document.removeEventListener('keydown', this.dismissRecapOnEscape);
    window.removeEventListener('five-people:sound-changed', this.soundChanged);
    this.recapDismissal?.remove();
    this.subtitle?.remove();
    this.characterRecap?.remove();
    this.speechBubble?.remove();
    void this.audioContext?.close();
    this.audioContext = undefined;
  }

  setSoundEnabled(enabled: boolean) {
    this.soundEnabled = enabled;
    if (!enabled) return;
    if (!this.audioContext) this.audioContext = new AudioContext();
    void this.audioContext.resume();
  }

  private playTone(
    frequency: number,
    duration = 0.08,
    type: OscillatorType = 'sine',
  ) {
    if (!this.soundEnabled || typeof AudioContext === 'undefined') return;
    if (!this.audioContext) this.audioContext = new AudioContext();
    if (this.audioContext.state !== 'running') return;

    const oscillator = this.audioContext.createOscillator();
    const gain = this.audioContext.createGain();
    const now = this.audioContext.currentTime;
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, now);
    gain.gain.setValueAtTime(0.035, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    oscillator.connect(gain);
    gain.connect(this.audioContext.destination);
    oscillator.start(now);
    oscillator.stop(now + duration);
  }

  private playPublicEventSound(event: PublicWorldEvent) {
    if (!this.soundEnabled) return;
    switch (event.type) {
      case 'action.applied':
        switch (event.payload.action.type) {
          case 'SPEAK':
            this.playTone(520, 0.07);
            break;
          case 'INTERACT':
            this.playTone(
              event.payload.action.interaction === 'punch' ||
                event.payload.action.interaction === 'kick' ||
                event.payload.action.interaction === 'slap'
                ? 180
                : 620,
              0.11,
              'triangle',
            );
            break;
          case 'REACT':
            this.playTone(420, 0.09, 'triangle');
            break;
          case 'USE_OBJECT':
            this.playTone(360, 0.12, 'square');
            break;
        }
        break;
      case 'world.context_changed':
        this.playTone(280, 0.1, 'triangle');
        break;
      case 'world.weather_changed':
        this.playTone(220, 0.14, 'sine');
        break;
      case 'world.object_added':
        this.playTone(480, 0.08, 'sine');
        break;
      case 'world.object_removed':
        this.playTone(260, 0.08, 'triangle');
        break;
    }
  }

  private requireAgent(agentId: string) {
    const actor = this.agents.get(agentId);
    if (!actor) throw new Error(`Unknown public agent ${agentId}`);
    return actor;
  }

  private tileCenter(coordinate: number) {
    return (coordinate + 0.5) * ROOM_TILE_SIZE;
  }

  private paletteIndex(agentId: string) {
    let hash = 0;
    for (const character of agentId) {
      hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
    }
    return hash % CHARACTER_COLORS.length;
  }

  private makeGraphics() {
    return this.make.graphics({ x: 0, y: 0 }, false);
  }
}

export function createRoomGame(
  parent: HTMLElement | string,
  snapshot: PublicSnapshot,
  onInspectAgent?: (agentId: string) => void,
) {
  const validatedSnapshot = PublicSnapshotSchema.parse(snapshot);
  return new Phaser.Game({
    type: Phaser.CANVAS,
    parent,
    backgroundColor: '#15120b',
    pixelArt: true,
    roundPixels: true,
    fps: { forceSetTimeOut: true },
    scale: {
      mode: Phaser.Scale.RESIZE,
      width: 960,
      height: 540,
    },
    scene: [new RoomScene(validatedSnapshot, onInspectAgent)],
  });
}
