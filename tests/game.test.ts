// End-to-end checks of the playable game through a minimal DOM stub: every
// lesson, every mode, duel lifecycle, touch input and the HUD.
import { test } from 'vitest';
import assert from 'node:assert/strict';

let seed = 314159;
Math.random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
// Only the arena canvas is a real event target now: menus and dialogs are Svelte state on `ui`.
function element() {
    const listeners: Record<string, Function[]> = {};
    const el: any = {
        width: 1280, height: 720, style: { setProperty() {} },
        addEventListener: (type: string, fn: Function) => { (listeners[type] ||= []).push(fn); },
        emit: (type: string, event = {}) => (listeners[type] || []).forEach(fn => fn({ target: el, preventDefault() {}, type, ...event })),
        getContext: () => new Proxy({}, { get: (_, key) => String(key).startsWith('create') ? () => ({ addColorStop() {} }) : () => {} }),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: el.width || 1280, height: el.height || 720 }),
    };
    return el;
}
const store = new Map<string, string>();
const env = globalThis as any;
env.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, String(v)), removeItem: (k: string) => store.delete(k) };
env.document = { ...element(), getElementById: () => element(), createElement: () => element(), documentElement: element(), body: element(), hidden: false };
env.window = globalThis;
env.innerWidth = 1280;
env.innerHeight = 720;
const windowListeners: Record<string, Function[]> = {};
env.addEventListener = (kind: string, fn: Function) => { (windowListeners[kind] ||= []).push(fn); };
env.requestAnimationFrame = () => {};
env.matchMedia = () => ({ matches: false });

const canvas = element();

const { Game } = await import('../src/lib/game.ts');
const { TutorialMode } = await import('../src/lib/tutorial.ts');
const { LESSONS } = await import('../src/lib/lessons.ts');
const { UPGRADES } = await import('../src/lib/catalog.ts');
const { levelRules, buildWorld, validCheckpoint } = await import('../src/lib/worlds.ts');
const { UIManager } = await import('../src/lib/ui.svelte.ts');
const ui = new UIManager();
const game = new Game({ canvas, ui });
game.audio = new Proxy({}, { get: () => () => {} }) as any;
const tutorial = new TutorialMode(game);
const advance = seconds => { for (let t = 0; t < seconds * 60 && game.gameState === 'playing'; t++) game.update(1 / 60); };
const index = id => LESSONS.findIndex(lesson => lesson.id === id);
const begin = i => { tutorial.start(i); ui.startFromIntro(); if (LESSONS[i].abilities.includes('freeze')) game.gameTime = 15; };
const aim = (x, y) => { game.input.pointer.x = x; game.input.pointer.y = y; };

test('all fifteen lessons set up, gate Freeze and never auto-complete', () => {
    assert.equal(LESSONS.length, 15);
    assert.equal(LESSONS[0].id, 'rally', 'hold-to-Rally comes first');
    assert.equal(LESSONS.at(-1).id, 'finale');
    LESSONS.forEach((lesson, i) => {
        tutorial.start(i);
        assert.equal(game.gameState, 'lesson-intro');
        assert.equal(game.boids.length, lesson.playerCount + (lesson.neutrals || 0) + lesson.enemies.reduce((s, e) => s + e.count, 0));
        assert.equal(ui.freeze.locked, !lesson.abilities.includes('freeze'));
        assert.equal(game.player.freezeCooldown, 0);
        ui.startFromIntro();
        game.update(1 / 60);
        assert.equal(game.gameState, 'playing', `${lesson.id} must not auto-complete`);
    });
});

test('player Freeze: half the group, 270px boundary, pause-safe timers, recharge, free misses', () => {
    begin(index('wide-freeze'));
    game.boids = [];
    const ally = game.addBoid(640, 350, 'dragon');
    const near = game.addBoid(910, 350, 'salamander');
    const spared = game.addBoid(840, 350, 'salamander');
    const second = game.addBoid(820, 350, 'salamander');
    const outside = game.addBoid(911, 350, 'salamander');
    aim(640, 350);
    game.setRally(true);
    game.castFreeze();
    assert.deepEqual([near.frozen, spared.frozen, second.frozen, outside.frozen, ally.frozen], [true, false, true, false, false]);
    assert.equal(near.freezeRemaining, 5);
    assert.equal(game.player.freezeCooldown, 45);
    assert.equal(game.player.rallying, false);
    game.pause(); game.update(5);
    assert.equal(near.freezeRemaining, 5);
    game.resume();
    tutorial.update = () => {};
    advance(1);
    assert.ok(Math.abs(near.freezeRemaining - 4) < 0.01);
    const frozenAt = { ...near.pos };
    advance(2);
    assert.deepEqual({ x: near.pos.x, y: near.pos.y }, { x: frozenAt.x, y: frozenAt.y }, 'frozen ships do not drift');
    advance(42.1);
    assert.equal(game.player.freezeCooldown, 0);
    assert.equal(near.frozen, false);
    delete tutorial.update;
    game.boids = [ally];
    game.castFreeze();
    assert.equal(game.player.freezeCooldown, 0, 'empty casts keep the charge');
});

test('every fresh mode shares the 15-second Freeze lockout', () => {
    game.quitToMenu();
    Object.assign(game, { practice: false, gameMode: 'conquest', playerTeam: 'dragon' });
    game.startGame();
    const enemy = game.boids.find(b => b.team !== 'dragon');
    aim(enemy.pos.x, enemy.pos.y);
    game.castFreeze();
    assert.equal(game.player.freezeWait, 15);
    assert.equal(game.boids.some(b => b.team !== 'dragon' && b.frozen), false);
    game.gameTime = 14.99; game.input.pressFreeze();
    assert.equal(game.input.freezeAiming, false);
    game.gameTime = 15; game.castFreeze();
    assert.equal(game.player.freezeCooldown, 45);
    assert.ok(game.boids.some(b => b.team !== 'dragon' && b.frozen));
});

test('touch: two-step Freeze aim, no accidental Rally, multi-touch isolation, cancelled gestures', () => {
    begin(index('freeze'));
    game.input.isTouch = true;
    game.input.pressFreeze();
    assert.equal(game.input.freezeAiming, true);
    
    canvas.emit('pointerdown', { pointerType: 'touch', pointerId: 1, button: 0, clientX: 870, clientY: 317 });
    assert.equal(game.input.freezeAiming, false);
    assert.equal(game.player.rallying, false);
    assert.equal(game.player.freezeCooldown, 45);
    canvas.emit('pointerdown', { pointerType: 'touch', pointerId: 2, button: 0, clientX: 300, clientY: 300 });
    assert.equal(game.player.rallying, true);
    canvas.emit('pointerdown', { pointerType: 'touch', pointerId: 3, button: 0, clientX: 900, clientY: 500 });
    assert.equal(game.input.pointer.x, 300, 'a second finger must not steal the Rally target');
    canvas.emit('pointercancel', { pointerId: 2 });
    assert.equal(game.player.rallying, false);
    assert.equal(game.input.pointerId, null);
    game.input.isTouch = false;
});

test('Back closes transient UI in order and resumes a paused match', () => {
    game.quitToMenu();
    Object.assign(game, { practice: false, gameMode: 'conquest', playerTeam: 'dragon' });
    game.startGame();
    ui.setDetailsOpen(true);
    assert.equal(ui.handleBack(), true);
    assert.equal(ui.detailsOpen, false);
    game.input.freezeAiming = true;
    assert.equal(ui.handleBack(), true);
    assert.equal(game.input.freezeAiming, false);
    assert.equal(game.gameState, 'playing');
    assert.equal(ui.handleBack(), true);
    assert.equal(game.gameState, 'paused');
    assert.equal(ui.overlays['pause-overlay'], true);
    assert.equal(ui.handleBack(), true);
    assert.equal(game.gameState, 'playing');
    assert.equal(ui.overlays['pause-overlay'], false);
    game.quitToMenu();
    assert.equal(ui.handleBack(), false, 'Home lets the native Activity finish');
});

test('Back from Pause Settings returns to the paused arena before resuming', () => {
    game.quitToMenu();
    game.showTeamSelect('conquest'); game.selectTeam('dragon');
    game.pause();
    ui.pauseSettings();
    assert.equal(ui.screen, 'settings-screen');
    assert.equal(ui.handleBack(), true);
    assert.equal(ui.screen, 'game-screen');
    assert.equal(game.gameState, 'paused');
    assert.equal(ui.overlays['pause-overlay'], true);
    assert.equal(ui.handleBack(), true);
    assert.equal(game.gameState, 'playing');
    game.quitToMenu();
});

test('Conquest maps stay fixed and restart keeps the seed', () => {
    game.showTeamSelect('conquest'); game.selectTeam('dragon');
    const terrain = () => game.sim.terrain.map(f => f.toJSON());
    const original = terrain(), originalSeed = game.world.seed;
    advance(3);
    assert.deepEqual(terrain(), original);
    game.startGame();
    assert.equal(game.world.seed, originalSeed);
    assert.deepEqual(terrain(), original);
});

test('Levels: bounded difficulty, seeded maps, advancement, retry and resume', () => {
    assert.deepEqual(levelRules(10), levelRules(10000));
    assert.deepEqual(buildWorld(42, 5), buildWorld(42, 5));
    for (const width of [320, 390, 768, 1280]) {
        const world = buildWorld(2, 10, width, 720);
        assert.ok(world.terrain.length <= 7);
        for (const t of world.terrain) assert.ok(t.x >= 0 && t.x <= width && t.y >= 0 && t.y <= 720 && Number.isFinite(t.radius));
    }
    game.showTeamSelect('levels'); ui.pickEnemies('passive'); game.selectTeam('phoenix');
    assert.equal(game.gameState, 'sector-intro');
    const sectorOne = game.world.seed;
    ui.startFromIntro(); game.update(1 / 60);
    assert.equal(game.gameState, 'playing', 'no immediate upgrade popup');
    game.victory();
    ui.resultAction();
    assert.equal(game.level, 2);
    assert.notEqual(game.world.seed, sectorOne);
    const sectorTwo = game.world.seed;
    game.restart();
    assert.equal(game.world.seed, sectorTwo);
    game.quitToMenu();
    game.levelEnemies = 'ai';
    assert.equal(game.resumeExpedition(), true);
    assert.deepEqual([game.level, game.world.seed, game.playerTeam, game.levelEnemies], [2, sectorTwo, 'phoenix', 'passive']);
    assert.equal(game.levelRivals.length, 0, 'Continue must not silently replace passive rivals with AI');
    assert.equal(validCheckpoint({ level: 3, seed: 1, team: 'dragon' }), true, 'legacy checkpoints default to AI');
    assert.equal(validCheckpoint({ level: 3, seed: 1, team: 'dragon', enemies: 'unknown' }), false);
    assert.equal(validCheckpoint({ level: -3, seed: 1, team: 'dragon' }), false);
});

test('Zen shifts terrain and replenishes; resizing scales the existing world', () => {
    game.showTeamSelect('zen'); game.selectTeam('dragon');
    const zenSeed = game.world.seed;
    game.zenShiftTimer = 0.001;
    game.update(1 / 60);
    assert.equal(game.zenShifts, 1);
    assert.notEqual(game.world.seed, zenSeed);
    game.boids = [];
    game.replenishZen();
    assert.ok(game.boids.some(b => b.team === 'dragon') && game.boids.some(b => b.team !== 'dragon'));
    const before = game.sim.terrain.map(f => ({ x: f.x / 1280, y: f.y / 720 }));
    env.innerWidth = 390; env.innerHeight = 844;
    game.resizeWorld();
    assert.equal(game.canvas.width, 390);
    assert.equal(game.input.pointerId, null);
    game.sim.terrain.forEach((f, i) => { assert.ok(Math.abs(f.x / game.renderer.width - before[i].x) < 1e-10); assert.ok(Math.abs(f.y / game.renderer.height - before[i].y) < 1e-10); });
    env.innerWidth = 1280; env.innerHeight = 720;
    game.resizeWorld();
});

test('control lessons are winnable through real simulation and progress persists', () => {
    for (const id of ['rally', 'surround', 'wide-freeze', 'freeze', 'freeze-rhythm', 'recruits']) {
        const i = index(id);
        begin(i);
        for (let attempt = 0; attempt < 12 && game.gameState === 'playing'; attempt++) {
            const lesson = LESSONS[i], target = lesson.target, enemy = game.boids.find(b => b.team !== game.playerTeam);
            aim(target ? target.x * game.renderer.width : enemy?.pos.x ?? 870, target ? target.y * game.renderer.height : enemy?.pos.y ?? 317);
            game.setRally(true); advance(3);
            game.setRally(false); advance(0.5);
            if (lesson.abilities.includes('freeze')) game.castFreeze();
            advance(5);
        }
        assert.equal(game.gameState, 'victory', `${id} must be winnable: ${JSON.stringify(tutorial.progress)}`);
    }
    assert.ok(JSON.parse(store.get('swarm-lessons-v2')).includes('recruits'));
    tutorial.next();
    assert.equal(tutorial.index, index('recruits') + 1);
    assert.equal(tutorial.progress.recruited, 0);
    tutorial.showLessons();
    assert.equal(ui.lessons.length, LESSONS.length);
});

test('navigation lessons are completed by steering alone', () => {
    for (const id of ['asteroids', 'nebula', 'black-hole']) {
        begin(index(id));
        game.setRally(true);
        for (let tick = 0; tick < 60 * 75 && game.gameState === 'playing'; tick++) {
            const lesson = LESSONS[index(id)], target = lesson.route?.[tutorial.progress.waypoints] || lesson.target;
            if (target) aim(target.x * game.renderer.width, target.y * game.renderer.height);
            game.update(1 / 60);
        }
        assert.equal(game.gameState, 'victory', `${id}: ${JSON.stringify(tutorial.progress)}`);
    }
});

test('mode lessons: two sectors, one reinforcement wave, evolving terrain', () => {
    begin(index('levels'));
    const first = game.world.seed;
    game.boids = game.boids.filter(b => b.team === game.playerTeam);
    tutorial.update();
    assert.equal(tutorial.progress.sectors, 1);
    assert.notEqual(game.world.seed, first);
    assert.ok(game.boids.some(b => b.team !== game.playerTeam));
    game.boids = game.boids.filter(b => b.team === game.playerTeam);
    tutorial.update();
    assert.equal(game.gameState, 'playing', 'a short completion beat first');
    advance(2);
    assert.equal(game.gameState, 'victory');
    begin(index('survival'));
    tutorial.progress.recruited = 8;
    tutorial.update();
    assert.equal(tutorial.progress.waves, 2);
    const size = game.boids.length;
    tutorial.update();
    assert.equal(game.boids.length, size, 'the second wave spawns once');
    begin(index('zen'));
    const seedBefore = game.world.seed;
    game.playerActed = true;
    game.zenShiftTimer = 0.001;
    game.update(1 / 60);
    assert.notEqual(game.world.seed, seedBefore);
    assert.equal(game.zenShifts, 1);
});

test('upgrades last one match and every mode renders', () => {
    game.showTeamSelect('conquest'); game.selectTeam('dragon');
    const radius = game.player.freezeRadius, ships = game.boids.length;
    UPGRADES.find(u => u.id === 'wider-freeze').apply(game.sim.modifiers('dragon'), game.sim, 'dragon');
    UPGRADES.find(u => u.id === 'reinforcements').apply(game.sim.modifiers('dragon'), game.sim, 'dragon');
    assert.ok(game.player.freezeRadius > radius);
    assert.equal(game.boids.length, ships + 25);
    tutorial.start(0);
    assert.equal(game.player.freezeRadius, radius);
    ui.startFromIntro();
    game.renderer.render(game, 0.016);
    game.showTeamSelect('levels'); game.selectTeam('dragon'); game.renderer.render(game, 0.016);
    game.showTeamSelect('survival'); game.selectTeam('dragon'); game.renderer.render(game, 0.016);
    advance(5);
    assert.equal(game.survival.wave, 1, 'the first survival wave arrives');
});

test('duels: shared rules, bounded gray ships, symmetric Freeze and pause handling', async () => {
    await game.startDuelMode('duel-hard');
    assert.equal(game.gameMode, 'duel');
    assert.deepEqual(game.sim.teams, ['dragon', 'salamander']);
    assert.equal(game.boids.filter(b => b.team === 'neutral').length, 24);
    assert.equal(game.sim.modifiers('salamander').speed, 1);
    const duelSeed = game.world.seed;
    for (let i = 0; i < 30; i++) game.updateDuel(12);
    assert.ok(game.boids.length <= 220);
    assert.ok(game.boids.filter(b => b.team === 'neutral').length <= 40);
    assert.equal(game.world.seed, duelSeed);

    game.gameTime = 15;
    const rival = game.sim.commander(game.opponentTeam);
    rival.freezeCooldown = 0;
    game.player.freezeCooldown = 10;
    const [ally, spared] = game.boids.filter(b => b.team === game.playerTeam);
    const gray = game.boids.find(b => b.team === 'neutral');
    for (const b of [ally, spared, gray]) b.pos.set(300, 300);
    game.boids.filter(b => b.team === game.playerTeam && b !== ally && b !== spared).forEach(b => b.pos.set(1200, 700));
    rival.apply({ type: 'freeze', x: 300, y: 300 });
    assert.equal(ally.freezeRemaining, 5, 'the rival Freeze works while the player recharges');
    assert.equal(spared.freezeRemaining, 0);
    assert.equal(gray.freezeRemaining, 0);
    assert.equal(rival.freezeCooldown, 45);

    rival.apply({ type: 'rally', x: 400, y: 400, holdSeconds: 1 });
    rival.apply({ type: 'wait' });
    assert.equal(rival.rallying, true);
    for (let i = 0; i < 66; i++) game.sim.step();
    assert.equal(rival.rallying, false);
    assert.ok(rival.coolOff > 0);

    game.pause();
    const cooldown = rival.freezeCooldown;
    game.update(10);
    assert.equal(rival.freezeCooldown, cooldown, 'paused time does not pass');
    game.resume();
    assert.equal(game.gameState, 'playing');
    game.quitToMenu();
});

test('Rally only lasts while the pointer is held', () => {
    for (const pointerType of ['touch', 'mouse']) {
        game.showTeamSelect('conquest'); game.selectTeam('dragon');
        
        canvas.emit('pointerdown', { pointerType, pointerId: 41, button: 0, clientX: 400, clientY: 300 });
        assert.equal(game.player.rallying, true);
        canvas.emit('pointerup', { pointerId: 41 });
        assert.equal(game.player.rallying, false, 'lifting releases Rally');
        assert.equal((game.input as any).toggleRally, undefined, 'there is no latched Rally');
    }
});

test('Jev entry starts a two-fleet duel and the HUD excludes gray ships from shares', async () => {
    const realFetch = env.fetch;
    env.fetch = async url => ({ ok: true, json: async () => String(url).includes('status') ? { configured: true } : { action: { type: 'wait' }, usage: { cost: 0.0001 } } });
    try {
        game.practice = true;
        await game.startDuelMode('duel-jev');
        assert.equal(game.gameMode, 'duel');
        assert.equal(game.practice, false);
        assert.equal(game.gameState, 'playing');
        assert.ok(game.boids.every(b => ['dragon', 'salamander', 'neutral'].includes(b.team)));
        game.update(1 / 60);
        assert.deepEqual(Object.keys(game.sim.counts).sort(), ['dragon', 'neutral', 'salamander']);
        game.sim.counts = { dragon: 80, salamander: 80, neutral: 40 };
        game.ui.refresh();
        assert.equal(ui.shareValue, '50%');
        assert.match(ui.matchStatus, /unclaimed/);
        await new Promise(resolve => setImmediate(resolve));
        game.quitToMenu();
    } finally { env.fetch = realFetch; }
});

test('the duel basics lesson can be completed', () => {
    begin(index('duel-basics'));
    for (let attempt = 0; attempt < 30 && game.gameState === 'playing'; attempt++) {
        const target = game.boids.find(b => b.team === 'neutral' && tutorial.progress.neutralRecruits < 6) || game.boids.find(b => b.team !== 'dragon' && b.team !== 'neutral');
        if (!target) { advance(2); break; }
        game.setRally(true);
        for (let step = 0; step < 10 && game.gameState === 'playing'; step++) {
            const mine = game.boids.filter(b => b.team === game.playerTeam);
            if (!mine.length) break;
            const anchor = mine.reduce((best, b) => ((b.pos.x - target.pos.x) ** 2 + (b.pos.y - target.pos.y) ** 2 < (best.pos.x - target.pos.x) ** 2 + (best.pos.y - target.pos.y) ** 2 ? b : best));
            const dx = target.pos.x - anchor.pos.x, dy = target.pos.y - anchor.pos.y, d = Math.hypot(dx, dy);
            const reach = Math.min(d, game.player.rallyRadius * 0.75);
            aim(d > 0 ? anchor.pos.x + dx / d * reach : target.pos.x, d > 0 ? anchor.pos.y + dy / d * reach : target.pos.y);
            advance(0.25);
        }
        game.setRally(false);
        aim(target.pos.x, target.pos.y);
        game.castFreeze(); advance(3);
    }
    assert.equal(game.gameState, 'victory', `duel lesson: ${JSON.stringify(tutorial.progress)}`);
});


test('rotating a fixed online arena cancels Freeze aim and releases guest Rally', () => {
    begin(index('wide-freeze'));
    game.renderer.fixArena({ width: 1280, height: 720 });
    const sent: any[] = [];
    game.online = { role: 'guest', peerId: 'host', holding: true } as any;
    game.lobby = { send: (...args: any[]) => sent.push(args) } as any;
    game.input.freezeAiming = true;
    game.input.pointerId = 17;
    game.player.rally(500, 300);
    env.innerWidth = 390; env.innerHeight = 844;
    game.resizeWorld();
    assert.equal(game.input.freezeAiming, false);
    assert.equal(game.input.pointerId, null);
    assert.equal(game.online.holding, false);
    assert.equal(game.player.rallying, false);
    assert.ok(sent.some(([kind, action]) => kind === 'input' && action.type === 'release'));
    assert.equal(game.renderer.width, 1280);
    assert.equal(game.renderer.height, 720);
    game.online = null; game.lobby = null;
    game.renderer.fixArena(null);
    env.innerWidth = 1280; env.innerHeight = 720; game.resizeWorld();
});


test('backgrounding an online guest releases controls even though the match cannot pause', () => {
    begin(index('wide-freeze'));
    const sent: any[] = [];
    game.online = { role: 'guest', peerId: 'host', holding: true } as any;
    game.lobby = { send: (...args: any[]) => sent.push(args) } as any;
    game.player.rally(250, 100);
    game.input.pointerId = 7;
    game.input.freezeAiming = true;
    windowListeners.blur.forEach(fn => fn());
    assert.equal(game.gameState, 'playing');
    assert.equal(game.online.holding, false);
    assert.equal(game.input.pointerId, null);
    assert.equal(game.input.freezeAiming, false);
    assert.ok(sent.some(([kind, action]) => kind === 'input' && action.type === 'release'));
    game.online = null; game.lobby = null;
});

test('consumed Escape closes details without also pausing the match', () => {
    game.quitToMenu();
    game.showTeamSelect('conquest'); game.selectTeam('dragon');
    ui.setDetailsOpen(true);
    assert.equal(ui.escape(), true);
    env.document.emit('keydown', { code: 'Escape', defaultPrevented: true });
    assert.equal(ui.detailsOpen, false);
    assert.equal(game.gameState, 'playing');
    assert.equal(ui.escape(), false);
    env.document.emit('keydown', { code: 'Escape', defaultPrevented: false });
    assert.equal(game.gameState, 'paused');
    env.document.emit('keydown', { code: 'Space', target: { tagName: 'BUTTON' } });
    assert.equal(game.gameState, 'paused', 'button shortcuts remain owned by the button');
    env.document.emit('keydown', { code: 'Escape', target: { tagName: 'BUTTON' } });
    assert.equal(game.gameState, 'playing', 'Escape works while Resume has focus');
    game.quitToMenu();
});

test('Grand Scale mode: zoomed-out huge arena, 1000+ boids, wheel & pinch zoom, off-screen simulation + culling', () => {
    game.showTeamSelect('grand');
    game.selectTeam('dragon');
    assert.equal(game.gameState, 'playing');
    assert.equal(game.renderer.zoomable, true);
    assert.ok(game.renderer.width >= 4000, 'arena is zoomed out on a grand scale');
    assert.ok(game.boids.length >= 1000, 'spawns over 1000 boids');
    assert.equal(game.sim.terrain.length, 6);
    assert.ok(game.sim.terrain.filter(t => t.type === 'blackHole').length <= 1, 'Grand Scale keeps obstacles uncluttered');

    // Wheel zoom in and out
    const initialZoom = game.renderer.zoom;
    canvas.emit('wheel', { deltaY: -400, clientX: 640, clientY: 360 });
    assert.ok(game.renderer.zoom > initialZoom, 'scroll wheel zooms in');
    const zoomed = game.renderer.zoom;

    // Off-screen ships still simulate while renderer culls them
    const offShip = game.boids.find(b => !game.renderer.isVisible(b.pos.x, b.pos.y, 40));
    assert.ok(offShip, 'some ships are outside the zoomed viewport');
    const beforePos = { x: offShip.pos.x, y: offShip.pos.y };
    game.update(1 / 60);
    assert.ok(offShip.pos.x !== beforePos.x || offShip.pos.y !== beforePos.y, 'off-screen ship is still simulated');
    game.renderer.render(game, 0.016);
    assert.ok(game.renderer.lastCulledShips > 0, 'off-screen ships are culled from rendering');
    assert.equal(game.renderer.lastRenderedShips + game.renderer.lastCulledShips, game.boids.length);

    // Pinch-to-zoom cancels Rally and adjusts zoom
    canvas.emit('pointerdown', { pointerType: 'touch', pointerId: 10, button: 0, clientX: 540, clientY: 360 });
    assert.equal(game.player.rallying, true);
    canvas.emit('pointerdown', { pointerType: 'touch', pointerId: 11, button: 0, clientX: 740, clientY: 360 });
    assert.equal(game.player.rallying, false, 'second finger cancels Rally to start pinch');
    canvas.emit('pointermove', { pointerType: 'touch', pointerId: 11, clientX: 840, clientY: 360 });
    assert.ok(game.renderer.zoom > zoomed, 'pinching apart zooms in further');
    canvas.emit('pointerup', { pointerType: 'touch', pointerId: 10 });
    canvas.emit('pointerup', { pointerType: 'touch', pointerId: 11 });

    // Leaving Grand Scale resets camera & world scale
    game.quitToMenu();
    assert.equal(game.renderer.zoomable, false);
    assert.equal(game.renderer.worldScale, 1);
    assert.equal(game.renderer.width, 1280);
});

test('AI rivals have staggered Freeze timers and add a random delay between casts', () => {
    game.showTeamSelect('grand');
    game.selectTeam('dragon');
    const cooldowns = game.levelRivals.map(({ team }) => game.sim.commander(team).freezeCooldown);
    assert.equal(cooldowns.length, 3);
    assert.ok(cooldowns.every(c => c >= game.rules.freezeLockout), 'all rivals respect initial lockout');
    assert.ok(new Set(cooldowns.map(c => Math.round(c))).size >= 2, 'rivals are staggered rather than synced');

    // When one AI casts Freeze, other ready AIs get pushed back by a random gap (>= 6s)
    game.sim.step();
    game.sim.time = 20;
    for (const { team } of game.levelRivals) game.sim.commander(team).freezeCooldown = 0;
    game.levelClock = 1;
    game.updateModeBefore(0);
    const after = game.levelRivals.map(({ team }) => game.sim.commander(team).freezeCooldown);
    const castCount = after.filter(c => c >= 44).length;
    assert.equal(castCount, 1, 'at most one AI casts Freeze on the same tick');
    assert.ok(after.filter(c => c < 44).every(c => c >= 6), 'other AIs are delayed by at least 6s');
    game.quitToMenu();
});
