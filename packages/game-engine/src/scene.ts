import {
  type MapObject,
  type Position,
  type PublicSnapshot,
  PublicSnapshotSchema,
  type PublicWorldEvent,
  PublicWorldEventSchema,
} from '@five-people/contracts';
import Phaser from 'phaser';
import {
  findPresentationPath,
  getResponsiveCameraZoom,
  ROOM_TILE_SIZE,
  validatePublicReplay,
} from './index.js';

type AgentStatus = PublicSnapshot['agents'][number]['status'];

const FLOOR_TEXTURE = 'five-people-floor';
const ROOM_COLORS = {
  floor: 0xc5b99d,
  wall: 0x51483e,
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
  private readonly initialSnapshot: PublicSnapshot;
  private readonly agentPositions = new Map<string, Position>();
  private readonly agentStatuses = new Map<string, AgentStatus>();
  private readonly agents = new Map<
    string,
    { sprite: Phaser.GameObjects.Sprite; name: Phaser.GameObjects.Text }
  >();
  private readonly objects = new Map<string, MapObject>();
  private readonly objectSprites = new Map<
    string,
    Phaser.GameObjects.Container
  >();
  private sequence: number;
  private subtitlePanel?: Phaser.GameObjects.Rectangle;
  private subtitleText?: Phaser.GameObjects.Text;
  private speechBubble: Phaser.GameObjects.Container | undefined;
  private weatherOverlay: Phaser.GameObjects.Rectangle | undefined;
  private readonly onInspectAgent: ((agentId: string) => void) | undefined;

  constructor(
    snapshot: PublicSnapshot,
    onInspectAgent?: (agentId: string) => void,
  ) {
    super({ key: 'FivePeopleRoom' });
    this.initialSnapshot = PublicSnapshotSchema.parse(snapshot);
    this.onInspectAgent = onInspectAgent;
    this.sequence = this.initialSnapshot.sequence;
    for (const agent of this.initialSnapshot.agents) {
      this.agentPositions.set(agent.id, { ...agent.position });
      this.agentStatuses.set(agent.id, agent.status);
    }
    for (const object of this.initialSnapshot.objects) {
      this.objects.set(object.id, object);
    }
  }

  create() {
    this.createFloor();
    this.createRoomFrame();
    for (const object of this.objects.values()) {
      this.createObject(object);
    }
    for (const agent of this.initialSnapshot.agents) {
      this.createAgent(agent.id, agent.name);
    }
    this.createSubtitlePanel();
    this.scale.on(Phaser.Scale.Events.RESIZE, this.resizeCamera, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.onShutdown, this);
    this.resizeCamera(this.scale.gameSize);
  }

  async playReplay(events: readonly unknown[]) {
    const validatedEvents = validatePublicReplay(this.initialSnapshot, events);
    for (const event of validatedEvents) {
      await this.applyPublicEvent(event);
    }
  }

  async applyPublicEvent(value: unknown) {
    const event = PublicWorldEventSchema.parse(value);
    if (
      event.episodeId !== this.initialSnapshot.episodeId ||
      event.sequence !== this.sequence + 1
    ) {
      throw new Error('Public event does not follow the current room state');
    }

    switch (event.type) {
      case 'action.applied':
        await this.applyAction(event);
        break;
      case 'agent.action_hidden':
      case 'root.intervention':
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
        this.setWeather(event.payload.weather);
        break;
    }
    this.sequence = event.sequence;
  }

  private createFloor() {
    const tile = this.makeGraphics();
    tile.fillStyle(ROOM_COLORS.floor);
    tile.fillRect(0, 0, ROOM_TILE_SIZE, ROOM_TILE_SIZE);
    tile.fillStyle(0xd0c4a8);
    tile.fillRect(0, 0, 16, 16);
    tile.fillStyle(0xb9ac91);
    tile.fillRect(20, 20, 8, 8);
    tile.lineStyle(1, 0xb5a98f);
    tile.strokeRect(0.5, 0.5, ROOM_TILE_SIZE - 1, ROOM_TILE_SIZE - 1);
    tile.generateTexture(FLOOR_TEXTURE, ROOM_TILE_SIZE, ROOM_TILE_SIZE);
    tile.destroy();

    this.add
      .tileSprite(
        0,
        0,
        this.initialSnapshot.map.width * ROOM_TILE_SIZE,
        this.initialSnapshot.map.height * ROOM_TILE_SIZE,
        FLOOR_TEXTURE,
      )
      .setOrigin(0)
      .setDepth(0);
  }

  private createRoomFrame() {
    const width = this.initialSnapshot.map.width * ROOM_TILE_SIZE;
    const height = this.initialSnapshot.map.height * ROOM_TILE_SIZE;
    const frame = this.add.graphics().setDepth(2);
    frame.fillStyle(ROOM_COLORS.wall);
    frame.fillRect(0, 0, width, 8);
    frame.fillRect(0, 0, 8, height);
    frame.fillRect(width - 8, 0, 8, height);
    frame.fillRect(0, height - 8, width, 8);
    frame.fillStyle(0x756958);
    frame.fillRect(8, 8, width - 16, 3);
    this.add
      .text(width / 2, 13, this.initialSnapshot.map.id, {
        fontFamily: 'monospace',
        fontSize: '10px',
        color: '#f4e9d2',
      })
      .setOrigin(0.5, 0)
      .setDepth(3);
  }

  private createObject(object: MapObject) {
    this.objectSprites.get(object.id)?.destroy();
    const container = this.add
      .container(
        this.tileCenter(object.position.x),
        this.tileCenter(object.position.y),
      )
      .setDepth(this.tileCenter(object.position.y) + 2);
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
      case 'other':
        draw(ROOM_COLORS.ink, -11, -9, 22, 19);
        draw(0x87908a, -9, -7, 18, 14);
        break;
    }
    container.add(graphic);
    this.objectSprites.set(object.id, container);
  }

  private createAgent(agentId: string, name: string) {
    const paletteIndex = this.paletteIndex(agentId);
    const palette = CHARACTER_COLORS[paletteIndex] ?? CHARACTER_COLORS[0];
    if (!palette) return;

    const frameKeys = [`agent-${agentId}-step-a`, `agent-${agentId}-step-b`];
    frameKeys.forEach((frameKey, index) => {
      const art = this.makeGraphics();
      this.drawCharacter(art, palette, index);
      art.generateTexture(frameKey, 32, 48);
      art.destroy();
    });

    this.anims.create({
      key: `agent-${agentId}-walk`,
      frames: frameKeys.map((key) => ({ key })),
      frameRate: 7,
      repeat: -1,
    });

    const position = this.agentPositions.get(agentId);
    if (!position) throw new Error(`Missing initial position for ${agentId}`);
    const sprite = this.add
      .sprite(
        this.tileCenter(position.x),
        this.tileCenter(position.y) + 6,
        frameKeys[0] ?? '',
      )
      .setOrigin(0.5, 1)
      .setDepth(this.tileCenter(position.y) + 12);
    if (this.onInspectAgent) {
      sprite.setInteractive({ useHandCursor: true });
      sprite.on('pointerover', () => this.onInspectAgent?.(agentId));
      sprite.on('pointerdown', () => this.onInspectAgent?.(agentId));
    }
    const nameLabel = this.add
      .text(sprite.x, sprite.y - 22, name, {
        fontFamily: 'monospace',
        fontSize: '8px',
        color: '#fff8e6',
        stroke: '#282b35',
        strokeThickness: 3,
      })
      .setOrigin(0.5, 1)
      .setDepth(sprite.depth + 1);
    this.agents.set(agentId, { sprite, name: nameLabel });
    this.setAgentStatus(agentId, this.agentStatuses.get(agentId) ?? 'idle');
  }

  private drawCharacter(
    art: Phaser.GameObjects.Graphics,
    palette: { hair: number; skin: number; clothes: number },
    frame: number,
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

    draw(palette.hair, 4, 1, 8, 4);
    draw(palette.skin, 5, 3, 6, 6);
    draw(ROOM_COLORS.ink, 6, 5, 1, 1);
    draw(ROOM_COLORS.ink, 9, 5, 1, 1);
    draw(palette.clothes, 4, 9, 8, 6);
    draw(ROOM_COLORS.ink, 3, 10, 2, 5);
    draw(ROOM_COLORS.ink, 11, 10, 2, 5);
    draw(ROOM_COLORS.ink, 5, 15, 3, frame === 0 ? 3 : 2);
    draw(ROOM_COLORS.ink, 9, 15, 3, frame === 1 ? 3 : 2);
    draw(0xe4c56a, 5, 10, 1, 1);
  }

  private createSubtitlePanel() {
    const width = this.initialSnapshot.map.width * ROOM_TILE_SIZE;
    const height = this.initialSnapshot.map.height * ROOM_TILE_SIZE;
    const panelWidth = Math.min(width - 20, 560);
    this.subtitlePanel = this.add
      .rectangle(width / 2, height - 22, panelWidth, 30, ROOM_COLORS.ink, 0.94)
      .setStrokeStyle(1, 0xf0d99b)
      .setDepth(100)
      .setVisible(false);
    this.subtitleText = this.add
      .text(width / 2, height - 22, '', {
        fontFamily: 'monospace',
        fontSize: '10px',
        color: '#fff8e6',
        align: 'center',
        wordWrap: { width: panelWidth - 18 },
      })
      .setOrigin(0.5)
      .setDepth(101)
      .setVisible(false);
  }

  private async applyAction(
    event: Extract<PublicWorldEvent, { type: 'action.applied' }>,
  ) {
    const { agentId, action } = event.payload;
    this.requireAgent(agentId);
    switch (action.type) {
      case 'MOVE_TO':
        this.setAgentStatus(agentId, 'moving');
        await this.moveAgent(agentId, action.position);
        break;
      case 'SPEAK':
        this.setAgentStatus(agentId, 'speaking');
        await this.showSpeech(agentId, action.text);
        break;
      case 'SIT': {
        const object = this.objects.get(action.objectId);
        if (!object)
          throw new Error(`Missing public object ${action.objectId}`);
        this.setAgentStatus(agentId, 'sitting');
        await this.moveAgent(agentId, object.position);
        break;
      }
      case 'SLEEP':
        this.setAgentStatus(agentId, 'sleeping');
        break;
      case 'REACT':
        this.setAgentStatus(agentId, 'idle');
        this.react(agentId, action.reaction);
        break;
      case 'USE_OBJECT':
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
    actor.sprite.play(`agent-${agentId}-walk`);
    if (path.length === 0) {
      this.setAgentPosition(agentId, target);
      actor.sprite.stop();
      actor.sprite.setTexture(`agent-${agentId}-step-a`);
      return;
    }

    for (const position of path) {
      await new Promise<void>((resolve) => {
        this.tweens.add({
          targets: actor.sprite,
          x: this.tileCenter(position.x),
          y: this.tileCenter(position.y) + 6,
          duration: 120,
          onUpdate: () => {
            actor.sprite.setDepth(actor.sprite.y + 6);
            actor.name.setPosition(actor.sprite.x, actor.sprite.y - 16);
          },
          onComplete: () => resolve(),
        });
      });
      this.agentPositions.set(agentId, { ...position });
    }
    actor.sprite.stop();
    actor.sprite.setTexture(`agent-${agentId}-step-a`);
    this.setAgentPosition(agentId, target);
  }

  private async showSpeech(agentId: string, text: string) {
    const actor = this.requireAgent(agentId);
    this.subtitleText?.setText(text).setVisible(true);
    this.subtitlePanel?.setVisible(true);
    this.speechBubble?.destroy();

    const bubbleWidth = Math.min(
      this.initialSnapshot.map.width * ROOM_TILE_SIZE - 24,
      Math.max(100, Math.min(260, text.length * 5 + 18)),
    );
    const bubble = this.add.container(actor.sprite.x, actor.sprite.y - 30);
    const bubbleText = this.add
      .text(0, 0, text, {
        fontFamily: 'monospace',
        fontSize: '9px',
        color: '#282b35',
        align: 'center',
        wordWrap: { width: bubbleWidth - 14 },
      })
      .setOrigin(0.5);
    const bubbleBackground = this.add
      .rectangle(
        0,
        0,
        bubbleWidth,
        Math.max(24, bubbleText.height + 12),
        0xfff3d5,
      )
      .setStrokeStyle(1, ROOM_COLORS.ink);
    bubble.add([bubbleBackground, bubbleText]);
    bubble.setDepth(102);
    this.speechBubble = bubble;

    await new Promise<void>((resolve) => {
      this.time.delayedCall(
        Math.min(5000, Math.max(1400, text.length * 24)),
        () => {
          this.subtitleText?.setVisible(false);
          this.subtitlePanel?.setVisible(false);
          this.speechBubble?.destroy();
          this.speechBubble = undefined;
          resolve();
        },
      );
    });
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

  private setAgentStatus(agentId: string, status: AgentStatus) {
    const actor = this.requireAgent(agentId);
    this.agentStatuses.set(agentId, status);
    actor.sprite.setScale(1, status === 'sitting' ? 0.8 : 1);
    if (status === 'moving') {
      actor.sprite.clearTint().play(`agent-${agentId}-walk`);
      return;
    }

    actor.sprite.stop();
    actor.sprite.setTexture(`agent-${agentId}-step-a`);
    if (status === 'sleeping') actor.sprite.setTint(0x9ca9cf);
    else actor.sprite.clearTint();
  }

  private setAgentPosition(agentId: string, position: Position) {
    const actor = this.requireAgent(agentId);
    this.agentPositions.set(agentId, { ...position });
    actor.sprite.setPosition(
      this.tileCenter(position.x),
      this.tileCenter(position.y) + 6,
    );
    actor.name.setPosition(actor.sprite.x, actor.sprite.y - 16);
    actor.sprite.setDepth(actor.sprite.y + 6);
  }

  private addObject(object: MapObject) {
    this.objects.set(object.id, object);
    this.createObject(object);
  }

  private removeObject(objectId: string) {
    this.objectSprites.get(objectId)?.destroy();
    this.objectSprites.delete(objectId);
    this.objects.delete(objectId);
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
      .setDepth(90);
  }

  private resizeCamera(gameSize: { width: number; height: number }) {
    const camera = this.cameras.main;
    camera.setZoom(
      getResponsiveCameraZoom(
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
  }

  private onShutdown() {
    this.scale.off(Phaser.Scale.Events.RESIZE, this.resizeCamera, this);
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
    backgroundColor: '#282b35',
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
