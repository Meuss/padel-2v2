import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Input } from "../src/input.js";

/** Input reads the DOM only through event listeners and one rectangle: bare EventTargets will do. */
class Canvas extends EventTarget {
  getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 });
}

let win: EventTarget;
let doc: EventTarget;
let canvas: Canvas;
let input: Input;

beforeEach(() => {
  win = new EventTarget();
  doc = new EventTarget();
  canvas = new Canvas();
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  input = new Input(canvas as unknown as HTMLElement);
});
afterEach(() => {
  input.dispose();
  vi.unstubAllGlobals();
});

const fire = (to: EventTarget, type: string, props: object = {}) =>
  to.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), props));
const down = (code: string, props: object = {}) => fire(win, "keydown", { code, key: code, ...props });
const up = (code: string, props: object = {}) => fire(win, "keyup", { code, key: code, ...props });

describe("Input", () => {
  it("left click is a Drive, right click a Lob, Q a Drop, each asked for once", () => {
    fire(canvas, "mousedown", { button: 0 });
    expect(input.poll().shot).toBe("drive");
    expect(input.poll().shot).toBeNull();
    fire(canvas, "mousedown", { button: 2 });
    expect(input.poll().shot).toBe("lob");
    down("KeyQ");
    down("KeyQ", { repeat: true });
    expect(input.poll().shot).toBe("drop");
    down("KeyQ", { repeat: true }); // held: not another Drop
    expect(input.poll().shot).toBeNull();
  });

  it("Shift dashes on the press only, and does not disturb the keys held", () => {
    down("KeyW");
    down("ShiftLeft");
    expect(input.poll()).toMatchObject({ dash: true, move: { x: 0, z: 1 } });
    down("ShiftLeft", { repeat: true });
    expect(input.poll().dash).toBe(false);
    up("KeyW", { key: "W" }); // released with Shift still down
    expect(input.poll().move).toEqual({ x: 0, z: 0 });
  });

  it("Space serves; arrows and WASD both move", () => {
    down("Space");
    down("ArrowRight");
    down("KeyS");
    expect(input.poll()).toMatchObject({ serve: true, move: { x: 1, z: -1 } });
    expect(input.poll().serve).toBe(false);
  });

  it("leaves the keys to a field being typed in: a nickname may hold a space", () => {
    const field = { matches: (q: string) => q.includes("input") };
    const e = Object.assign(new Event("keydown", { cancelable: true }), { code: "Space", key: " " });
    Object.defineProperty(e, "target", { value: field });
    win.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(input.poll().serve).toBe(false);
  });

  it.each([
    ["the window loses focus", () => fire(win, "blur")],
    ["the tab is hidden", () => fire(doc, "visibilitychange")],
    ["⌘ is released, having swallowed the keyups", () => up("MetaLeft", { key: "Meta" })],
  ])("lets go of everything when %s", (_when, happen) => {
    down("KeyD");
    down("ShiftLeft");
    down("KeyQ");
    down("Space");
    happen();
    expect(input.poll()).toMatchObject({ move: { x: 0, z: 0 }, dash: false, shot: null, serve: false });
  });

  it("ignores browser shortcuts", () => {
    down("KeyS", { metaKey: true });
    down("KeyQ", { ctrlKey: true });
    expect(input.poll()).toMatchObject({ move: { x: 0, z: 0 }, shot: null });
  });
});
