import { Vector } from './vector.ts';

const FREEZE_KEYS = ['Space', 'KeyQ', 'KeyE', 'Digit1', 'Digit2'];

// Pointer Events keep mouse, touch and pen on one targeting path.
export class InputHandler {
    declare canvas: any;
    declare game: any;
    declare pointer: Vector;
    declare pointerId: any;
    declare freezeAiming: boolean;
    declare isTouch: boolean;
    declare touches: Map<number, { x: number; y: number }>;
    declare pinching: boolean;
    declare pinchDist: number;
    declare pinchMid: { x: number; y: number } | null;
    declare panPointerId: any;
    declare panLast: { x: number; y: number } | null;
    constructor(canvas, game) {
        this.canvas = canvas;
        this.game = game;
        this.pointer = new Vector(window.innerWidth / 2, window.innerHeight / 2);
        this.pointerId = null;
        this.freezeAiming = false;
        this.isTouch = Boolean(window.matchMedia?.('(pointer: coarse)').matches);
        this.touches = new Map();
        this.pinching = false;
        this.pinchDist = 0;
        this.pinchMid = null;
        this.panPointerId = null;
        this.panLast = null;
        const playing = () => game.gameState === 'playing';
        const screenCoords = event => {
            const rect = canvas.getBoundingClientRect();
            return {
                x: (event.clientX - rect.left) * canvas.width / rect.width,
                y: (event.clientY - rect.top) * canvas.height / rect.height,
            };
        };
        const locate = event => {
            const { x, y } = screenCoords(event);
            const r = game.renderer;
            if (r?.toWorld) {
                const world = r.toWorld(x, y);
                this.pointer = new Vector(world.x, world.y);
            } else {
                const scale = r?.viewScale || 1, ox = r?.offsetX || 0, oy = r?.offsetY || 0;
                this.pointer = new Vector((x - ox) / scale, (y - oy) / scale);
            }
        };
        const pinchMetrics = () => {
            const [a, b] = [...this.touches.values()];
            return {
                dist: Math.hypot(b.x - a.x, b.y - a.y),
                mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
            };
        };

        canvas.addEventListener('pointerdown', event => {
            if (!playing()) return;
            if (event.pointerType === 'touch') {
                this.isTouch = true;
                if (game.renderer?.zoomable) {
                    this.touches.set(event.pointerId, screenCoords(event));
                    if (this.touches.size >= 2) {
                        if (this.pointerId !== null) {
                            this.pointerId = null;
                            game.setRally(false);
                        }
                        this.pinching = true;
                        const metrics = pinchMetrics();
                        this.pinchDist = metrics.dist;
                        this.pinchMid = metrics.mid;
                        event.preventDefault();
                        return;
                    }
                    if (this.pinching) return;
                }
            }
            if (game.renderer?.zoomable && (event.button === 1 || (event.button === 0 && event.shiftKey))) {
                this.panPointerId = event.pointerId;
                this.panLast = screenCoords(event);
                canvas.setPointerCapture?.(event.pointerId);
                event.preventDefault();
                return;
            }
            if (this.pointerId !== null) return;
            locate(event);
            event.preventDefault();
            if (event.button === 2 || this.freezeAiming) {
                this.freezeAiming = false;
                game.castFreeze();
                return;
            }
            if (event.button !== 0) return;
            this.pointerId = event.pointerId;
            canvas.setPointerCapture?.(event.pointerId);
            game.setRally(true);
        });
        canvas.addEventListener('pointermove', event => {
            if (this.panPointerId !== null && event.pointerId === this.panPointerId) {
                const pos = screenCoords(event);
                if (this.panLast) game.renderer?.panBy(pos.x - this.panLast.x, pos.y - this.panLast.y);
                this.panLast = pos;
                return;
            }
            if (this.touches.has(event.pointerId)) {
                this.touches.set(event.pointerId, screenCoords(event));
                if (this.pinching && this.touches.size >= 2) {
                    const { dist, mid } = pinchMetrics();
                    if (this.pinchMid) game.renderer?.panBy(mid.x - this.pinchMid.x, mid.y - this.pinchMid.y);
                    if (this.pinchDist > 8 && dist > 8) {
                        game.renderer?.zoomAt(dist / this.pinchDist, mid.x, mid.y);
                        game.ui?.refreshZoom?.();
                    }
                    this.pinchDist = dist;
                    this.pinchMid = mid;
                    return;
                }
            }
            if (this.pointerId !== null && event.pointerId !== this.pointerId) return;
            locate(event);
        });
        const release = event => {
            if (event.pointerId === this.panPointerId) {
                this.panPointerId = null;
                this.panLast = null;
                return;
            }
            if (this.touches.has(event.pointerId)) {
                this.touches.delete(event.pointerId);
                if (this.touches.size === 0) {
                    this.pinching = false;
                    this.pinchDist = 0;
                    this.pinchMid = null;
                } else if (this.touches.size >= 2) {
                    const metrics = pinchMetrics();
                    this.pinchDist = metrics.dist;
                    this.pinchMid = metrics.mid;
                }
            }
            if (event.pointerId !== this.pointerId) return;
            this.pointerId = null;
            if (playing()) game.setRally(false);
        };
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(type, release);
        canvas.addEventListener('wheel', event => {
            if (!playing() || !game.renderer?.zoomable) return;
            event.preventDefault();
            const { x, y } = screenCoords(event);
            const factor = Math.exp(-event.deltaY * 0.0015);
            game.renderer.zoomAt(factor, x, y);
            const world = game.renderer.toWorld(x, y);
            this.pointer.set(world.x, world.y);
            game.ui?.refreshZoom?.();
        }, { passive: false });
        canvas.addEventListener('contextmenu', event => event.preventDefault());
        const background = () => { game.resetHeldInput(); game.pause(); };
        window.addEventListener('blur', background);
        document.addEventListener('visibilitychange', () => { if (document.hidden) background(); });
        document.addEventListener('keydown', event => {
            // Text fields own keys; buttons own gameplay shortcuts but still allow Escape.
            const tag = (event.target as HTMLElement | null)?.tagName;
            if (event.defaultPrevented || event.repeat || ['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) || (tag === 'BUTTON' && event.code !== 'Escape')) return;
            if (playing() && FREEZE_KEYS.includes(event.code)) { event.preventDefault(); game.castFreeze(); }
            else if (playing() && game.renderer?.zoomable && ['Equal', 'NumpadAdd'].includes(event.code)) {
                event.preventDefault(); game.renderer.zoomAt(1.25); game.ui?.refreshZoom?.();
            } else if (playing() && game.renderer?.zoomable && ['Minus', 'NumpadSubtract'].includes(event.code)) {
                event.preventDefault(); game.renderer.zoomAt(0.8); game.ui?.refreshZoom?.();
            } else if (playing() && game.renderer?.zoomable && ['Digit0', 'Numpad0'].includes(event.code)) {
                event.preventDefault(); game.renderer.resetCamera(); game.ui?.refreshZoom?.();
            } else if (playing() && game.renderer?.zoomable && ['ArrowLeft', 'KeyA'].includes(event.code)) {
                event.preventDefault(); game.renderer.panBy(90, 0);
            } else if (playing() && game.renderer?.zoomable && ['ArrowRight', 'KeyD'].includes(event.code)) {
                event.preventDefault(); game.renderer.panBy(-90, 0);
            } else if (playing() && game.renderer?.zoomable && ['ArrowUp', 'KeyW'].includes(event.code)) {
                event.preventDefault(); game.renderer.panBy(0, 90);
            } else if (playing() && game.renderer?.zoomable && ['ArrowDown', 'KeyS'].includes(event.code)) {
                event.preventDefault(); game.renderer.panBy(0, -90);
            } else if (event.code === 'Escape' || event.code === 'KeyP') {
                if (this.freezeAiming) this.freezeAiming = false;
                else if (playing()) game.pause();
                else if (game.gameState === 'paused') game.resume();
            } else if (event.code === 'KeyR' && ['playing', 'paused'].includes(game.gameState)) game.restart();
        });
    }

    reset() {
        this.pointerId = null;
        this.freezeAiming = false;
        this.touches.clear();
        this.pinching = false;
        this.pinchDist = 0;
        this.pinchMid = null;
        this.panPointerId = null;
        this.panLast = null;
    }

    /** Ends the current drag without releasing Rally twice (Freeze already released it). */
    endGesture() { this.pointerId = null; }

    /** Touch aims Freeze with a second tap; mouse and keyboard cast at the pointer. */
    pressFreeze() {
        const game = this.game;
        if (game.gameState !== 'playing' || game.player.freezeWait > 0) return;
        if (!this.isTouch) { game.castFreeze(); return; }
        game.setRally(false);
        this.pointerId = null;
        this.freezeAiming = !this.freezeAiming;
    }
}
