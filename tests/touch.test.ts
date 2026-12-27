import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { dialog, onTwoFingers, touchText } from '../src/core/ui';
import { TouchInput, initTouch, isDirect } from '../src/ui/touch';

describe('touchText', () => {
  it('leaves text alone when a mouse is in use', () => {
    expect(touchText('Click a field to fill it in.', false)).toBe('Click a field to fill it in.');
  });
  it('says tap and leaves out keys', () => {
    expect(touchText('Click a field to fill it in.', true)).toBe('Tap a field to fill it in.');
    expect(touchText('Drag a box, or click to place it. Press Return to place it on this page, Esc to cancel.', true)).toBe('Drag a box, or tap to place it.');
    expect(touchText('Click where you want to type. Esc or click elsewhere to finish; double-click text to edit it.', true)).toBe('Tap where you want to type. Tap elsewhere to finish; double-tap text to edit it.');
    expect(touchText('Drag over the area that should be clickable.', true)).toBe('Drag over the area that should be clickable.');
  });
  it('never returns nothing', () => {
    expect(touchText('Press Enter to continue.', true)).toBe('Press Enter to continue.');
  });
});

describe('TouchInput', () => {
  let tool: any;
  let viewer: any;
  let touch: TouchInput;
  let selection: string[];
  let onTool: () => void;
  let el: HTMLElement;
  const at = (hit: any = null, handle: string | null = null): any => ({ pv: {}, x: 1, y: 1, hit, handle, objEl: null });
  const pointer = (type: string, x: number, y: number, o: any = {}): any => {
    const e: any = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperties(e, { pointerId: { value: o.id ?? 1 }, pointerType: { value: o.kind ?? 'touch' }, isPrimary: { value: o.primary ?? true }, timeStamp: { value: o.t ?? 0 } });
    return e;
  };
  /** A press, which the document hears about before the viewer does. */
  const press = (e: any, target: any) => {
    document.dispatchEvent(e);
    return touch.pointerDown(e, target);
  };
  const fingers = (type: string, points: [number, number, number?][]) => {
    const e: any = new Event(type, { bubbles: true, cancelable: true });
    e.touches = points.map(([clientX, clientY, id], i) => ({ identifier: id ?? i, clientX, clientY, target: el }));
    el.dispatchEvent(e);
    return e;
  };

  beforeEach(() => {
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
    el = document.createElement('div');
    const pagesEl = document.createElement('div');
    el.append(pagesEl);
    document.body.append(el);
    el.scrollBy = vi.fn() as any;
    tool = { id: 'draw-pen', freehand: true, pointerDown: () => true };
    selection = [];
    viewer = { el, pagesEl, scale: 1, zoomMode: 'fit-width', isDragging: false, press: vi.fn(), canMove: (o: any) => !o.fixed, replayDrag: vi.fn(), endDrag: vi.fn(), emit: vi.fn(), zoomAt: vi.fn(), setZoom: vi.fn(), commitEdits: vi.fn(), isTextTarget: () => false, isTextNode: () => false };
    onTool = () => {};
    touch = new TouchInput({ on: (_: string, fn: () => void) => (onTool = fn), tool: () => tool, store: { get selection() { return selection; }, clearSelection: vi.fn() } } as any, viewer);
  });
  afterEach(() => document.body.replaceChildren());

  it('leaves the mouse, and a drawing tablet without a touch screen, to the viewer', () => {
    expect(press(pointer('pointerdown', 0, 0, { kind: 'mouse' }), at())).toBe(false);
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 0, configurable: true });
    expect(isDirect({ pointerType: 'pen' })).toBe(false);
  });

  it('waits for a second finger, then replays what it held back', () => {
    const down = pointer('pointerdown', 10, 10);
    press(down, at());
    const early = pointer('pointermove', 20, 10, { t: 20 });
    document.dispatchEvent(early);
    expect(viewer.press).not.toHaveBeenCalled();
    document.dispatchEvent(pointer('pointermove', 26, 10, { t: 90 }));
    expect(viewer.press).toHaveBeenCalledTimes(1);
    expect(viewer.press.mock.calls[0][0]).toBe(down);
    expect(viewer.press.mock.calls[0][2]).toBe(true); // a drag, so never the second half of a double tap
    expect(viewer.replayDrag.mock.calls.map((c: any[]) => c[0])).toEqual([early]);
  });

  it('takes a quick short stroke for a stroke, not for a tap', () => {
    const down = pointer('pointerdown', 10, 10);
    press(down, at());
    const moves = [pointer('pointermove', 16, 12, { t: 15 }), pointer('pointermove', 24, 15, { t: 30 })];
    for (const m of moves) document.dispatchEvent(m);
    let released = 0;
    window.addEventListener('pointerup', () => released++, { once: true });
    document.dispatchEvent(pointer('pointerup', 26, 16, { t: 40 }));
    expect(viewer.press).toHaveBeenCalledTimes(1);
    expect(viewer.press.mock.calls[0][2]).toBe(true);
    expect(viewer.replayDrag.mock.calls.map((c: any[]) => c[0])).toEqual(moves);
    expect(released).toBe(1);
  });

  it('turns a second finger into a pinch without using the tool', () => {
    press(pointer('pointerdown', 100, 100), at());
    expect(fingers('touchstart', [[100, 100], [200, 100]]).defaultPrevented).toBe(true);
    fingers('touchmove', [[50, 100], [250, 100]]);
    expect(viewer.pagesEl.style.transform).toContain('scale(2)');
    fingers('touchend', [[50, 100]]);
    document.dispatchEvent(pointer('pointerup', 50, 100));
    expect(viewer.press).not.toHaveBeenCalled();
    expect(viewer.zoomAt).toHaveBeenCalledWith(2, 150, 100, 150, 100);
    expect(viewer.pagesEl.style.transform).toBe('');
  });

  it('keeps the zoom on a two-finger scroll', () => {
    fingers('touchstart', [[100, 300], [200, 300]]);
    fingers('touchmove', [[100, 200], [201, 200]]);
    fingers('touchend', []);
    expect(viewer.zoomAt).not.toHaveBeenCalled();
    expect(el.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 100 }));
  });

  it('scrolls over an unselected item but moves a selected one', () => {
    tool = { id: 'select' };
    const hit = { id: 'a' };
    press(pointer('pointerdown', 10, 10), at(hit));
    document.dispatchEvent(pointer('pointermove', 10, 60, { t: 100 }));
    document.dispatchEvent(pointer('pointerup', 10, 60, { t: 120 }));
    expect(viewer.press).not.toHaveBeenCalled();
    selection = ['a'];
    press(pointer('pointerdown', 10, 10), at(hit));
    document.dispatchEvent(pointer('pointermove', 10, 60, { t: 100 }));
    expect(viewer.press).toHaveBeenCalledTimes(1);
  });

  it('scrolls over a selected highlight, which can not be moved', () => {
    tool = { id: 'select' };
    selection = ['a'];
    press(pointer('pointerdown', 10, 10), at({ id: 'a', fixed: true }));
    fingers('touchstart', [[10, 10]]);
    document.dispatchEvent(pointer('pointermove', 10, 60, { t: 100 }));
    expect(fingers('touchmove', [[10, 60]]).defaultPrevented).toBe(false);
    expect(viewer.press).not.toHaveBeenCalled();
  });

  it('stops fingers from drawing once a stylus has', () => {
    press(pointer('pointerdown', 10, 10, { kind: 'pen' }), at());
    expect(viewer.press).toHaveBeenCalledTimes(1);
    document.dispatchEvent(pointer('pointerup', 10, 10, { kind: 'pen' }));
    press(pointer('pointerdown', 50, 50, { id: 2 }), at());
    document.dispatchEvent(pointer('pointermove', 50, 120, { id: 2, t: 100 }));
    document.dispatchEvent(pointer('pointerup', 50, 120, { id: 2 }));
    press(pointer('pointerdown', 50, 50, { id: 3 }), at());
    document.dispatchEvent(pointer('pointerup', 50, 50, { id: 3 }));
    expect(viewer.press).toHaveBeenCalledTimes(1);
    // Picking a tool again gives the finger its turn back.
    onTool();
    press(pointer('pointerdown', 50, 50, { id: 4 }), at());
    document.dispatchEvent(pointer('pointermove', 50, 120, { id: 4, t: 100 }));
    expect(viewer.press).toHaveBeenCalledTimes(2);
  });

  it('lets tools that wait for the release hear a tap, even when the tap redraws the item', () => {
    tool = { id: 'select' };
    const item = document.createElement('div');
    el.append(item);
    const heard: string[] = [];
    const up = (e: Event) => heard.push((e as PointerEvent).pointerType);
    viewer.press = vi.fn(() => {
      item.remove();
      window.addEventListener('pointerup', up, true);
    });
    press(pointer('pointerdown', 10, 10), at({ id: 'a' }));
    item.dispatchEvent(pointer('pointerup', 10, 10));
    window.removeEventListener('pointerup', up, true);
    expect(viewer.press).toHaveBeenCalledTimes(1);
    expect(heard).toHaveLength(1);
  });

  it('lets the stylus take over from a palm that landed first', () => {
    press(pointer('pointerdown', 200, 200), at());
    const pen = pointer('pointerdown', 10, 10, { kind: 'pen', id: 9 });
    press(pen, at());
    expect(viewer.press).toHaveBeenCalledTimes(1);
    expect(viewer.press.mock.calls[0][0]).toBe(pen);
    document.dispatchEvent(pointer('pointerup', 200, 200)); // the palm lifts
    expect(viewer.press).toHaveBeenCalledTimes(1);
  });

  it('does not open a menu while a stroke is being drawn', () => {
    const menu = vi.fn();
    el.addEventListener('contextmenu', menu);
    press(pointer('pointerdown', 10, 10, { kind: 'pen' }), at());
    viewer.pagesEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu).not.toHaveBeenCalled();
    document.dispatchEvent(pointer('pointerup', 10, 10, { kind: 'pen' }));
    viewer.pagesEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu).toHaveBeenCalledTimes(1);
  });

  it('keeps following the same two fingers when a third one lands', () => {
    fingers('touchstart', [[100, 100, 5], [200, 100, 6]]);
    fingers('touchmove', [[150, 400, 4], [50, 100, 5], [250, 100, 6]]);
    expect(viewer.pagesEl.style.transform).toContain('scale(2)');
    fingers('touchend', [[150, 400, 4], [250, 100, 6]]);
    expect(viewer.zoomAt).toHaveBeenCalledWith(2, 150, 100, 150, 100);
  });

  it('starts afresh when the end of the last gesture got lost', () => {
    press(pointer('pointerdown', 10, 10), at());
    document.dispatchEvent(pointer('pointermove', 60, 10, { t: 100 }));
    viewer.isDragging = true;
    viewer.endDrag = vi.fn(() => (viewer.isDragging = false));
    press(pointer('pointerdown', 50, 50, { id: 2 }), at());
    document.dispatchEvent(pointer('pointermove', 50, 120, { id: 2, t: 100 }));
    expect(viewer.endDrag).toHaveBeenCalledTimes(1);
    expect(viewer.press).toHaveBeenCalledTimes(2);
  });

  it('keeps pinching, and leaves the next tap alone, when the page is redrawn under the fingers', () => {
    tool = { id: 'select' };
    const canvas = document.createElement('canvas');
    viewer.pagesEl.append(canvas);
    const on = (type: string, points: [number, number, number][], target: Element = canvas) => {
      const e: any = new Event(type, { bubbles: true, cancelable: true });
      e.touches = points.map(([clientX, clientY, identifier]) => ({ identifier, clientX, clientY, target }));
      target.dispatchEvent(e);
      return e;
    };
    const down = pointer('pointerdown', 100, 100);
    canvas.addEventListener('pointerdown', (e) => touch.pointerDown(e as PointerEvent, at()), { once: true });
    canvas.dispatchEvent(down);
    on('touchstart', [[100, 100, 1], [200, 100, 2]]);
    canvas.remove();
    on('touchmove', [[50, 100, 1], [250, 100, 2]]);
    expect(viewer.pagesEl.style.transform).toContain('scale(2)');
    on('touchend', [[250, 100, 2]]);
    expect(viewer.zoomAt).toHaveBeenCalledWith(2, 150, 100, 150, 100);
    // The second finger's end is lost. The next tap lands on a form field, which the viewer leaves alone.
    const field = document.createElement('input');
    viewer.pagesEl.append(field);
    field.dispatchEvent(pointer('pointerdown', 10, 10, { id: 3 }));
    expect(on('touchend', [], field).defaultPrevented).toBe(false);
  });

  it('starts a pinch when the first finger is on a page that was just redrawn', () => {
    const gone = document.createElement('canvas');
    const e: any = new Event('touchstart', { bubbles: true, cancelable: true });
    e.touches = [{ identifier: 1, clientX: 100, clientY: 100, target: gone }, { identifier: 2, clientX: 200, clientY: 100, target: el }];
    el.dispatchEvent(e);
    expect(touch.pinching).toBe(true);
  });

  it('drops a press that the browser takes over for scrolling', () => {
    tool = { id: 'select' };
    press(pointer('pointerdown', 10, 10), at({ id: 'a' }));
    document.dispatchEvent(pointer('pointercancel', 10, 14));
    document.dispatchEvent(pointer('pointerup', 10, 14));
    expect(viewer.press).not.toHaveBeenCalled();
  });
});

describe('onTwoFingers', () => {
  let el: HTMLElement;
  let left: HTMLElement;
  let right: HTMLElement;
  let on: any;
  type Finger = [id: number, x: number, y: number, target: HTMLElement];
  const send = (type: string, target: HTMLElement, fingers: Finger[], cancelable = true) => {
    const e: any = new Event(type, { bubbles: true, cancelable });
    e.touches = fingers.map(([identifier, clientX, clientY, target]) => ({ identifier, clientX, clientY, target }));
    target.dispatchEvent(e);
    return e;
  };

  beforeEach(() => {
    el = document.createElement('div');
    left = el.appendChild(document.createElement('div'));
    right = el.appendChild(document.createElement('div'));
    document.body.append(el);
    on = { start: vi.fn(), move: vi.fn(), end: vi.fn() };
    onTwoFingers(el, on);
  });
  afterEach(() => document.body.replaceChildren());

  it('counts the distance once with a finger on each side, however the browser reports them', () => {
    const start: Finger[] = [[1, 100, 100, left], [2, 200, 100, right]];
    send('touchstart', left, start);
    send('touchstart', right, start);
    const now: Finger[] = [[1, 75, 100, left], [2, 225, 100, right]];
    send('touchmove', left, now);
    send('touchmove', right, now);
    expect(on.start).toHaveBeenCalledTimes(1);
    expect(on.move).toHaveBeenLastCalledWith(1.5, 0, 0);
  });

  it('goes on after a pause, when the page under the fingers was redrawn', () => {
    send('touchstart', left, [[1, 100, 100, left], [2, 200, 100, left]]);
    left.remove();
    expect(send('touchmove', left, [[1, 50, 100, left], [2, 350, 130, left]]).defaultPrevented).toBe(true);
    expect(on.move).toHaveBeenCalledWith(expect.closeTo(3.015, 2), 50, 15);
    send('touchend', left, [[2, 350, 130, left]]);
    expect(on.end).toHaveBeenCalledTimes(1);
  });

  it('leaves one finger, and a scroll that is under way, to the browser', () => {
    expect(send('touchstart', left, [[1, 100, 100, left]]).defaultPrevented).toBe(false);
    send('touchstart', left, [[1, 100, 100, left], [2, 200, 100, left]], false);
    expect(on.start).not.toHaveBeenCalled();
  });

  it('leaves a stylus to scroll while the hand rests on the screen', () => {
    const e: any = new Event('touchstart', { bubbles: true, cancelable: true });
    e.touches = [{ identifier: 1, clientX: 300, clientY: 400, target: left }, { identifier: 2, clientX: 100, clientY: 100, target: left, touchType: 'stylus' }];
    left.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    expect(on.start).not.toHaveBeenCalled();
  });

  it('does not mind a third finger', () => {
    send('touchstart', left, [[1, 100, 100, left], [2, 200, 100, left]]);
    send('touchstart', left, [[1, 100, 100, left], [2, 200, 100, left], [3, 0, 0, left]]);
    send('touchend', left, [[1, 100, 100, left], [2, 200, 100, left]]);
    expect(on.start).toHaveBeenCalledTimes(1);
    expect(on.end).not.toHaveBeenCalled();
  });
});

describe('the on-screen keyboard', () => {
  const rect = (top: number, bottom: number) => () => ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON() {} }) as DOMRect;
  let screen: any;
  let el: HTMLElement;
  let pagesEl: HTMLElement;
  let commitEdits: any;
  const field = (top: number, bottom: number) => {
    const f = document.createElement('textarea');
    f.getBoundingClientRect = rect(top, bottom);
    Object.defineProperty(f, 'offsetHeight', { value: bottom - top });
    pagesEl.append(f);
    f.focus();
    return f;
  };
  const inFocus = (yes: boolean) => vi.spyOn(document, 'hasFocus').mockReturnValue(yes);
  const keyboard = (height: number) => {
    screen.height = 800 - height;
    screen.dispatchEvent(new Event('resize'));
  };

  beforeEach(() => {
    document.documentElement.setAttribute('data-touch', '');
    screen = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 });
    vi.stubGlobal('visualViewport', screen);
    el = document.createElement('div');
    pagesEl = document.createElement('div');
    el.append(pagesEl);
    document.body.append(el);
    el.getBoundingClientRect = rect(100, 800);
    el.scrollBy = vi.fn() as any;
    new TouchInput({ on() {} } as any, { el, pagesEl, commitEdits: (commitEdits = vi.fn()) } as any);
    inFocus(true);
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-touch');
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('does not cover what is being typed in', () => {
    field(600, 640);
    keyboard(350); // the screen is visible down to 450
    expect(el.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 640 + 16 - 450 }));
    expect(pagesEl.style.paddingBottom).toBe('374px'); // so that the last page can move up too
    keyboard(0);
    expect(pagesEl.style.paddingBottom).toBe('');
  });

  it('keeps the top of a tall box in sight', () => {
    field(200, 780);
    keyboard(350);
    expect(el.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 200 - 100 - 64 }));
  });

  it('leaves the page alone when the field is in view, or with a mouse', () => {
    const f = field(200, 240);
    keyboard(350);
    f.getBoundingClientRect = rect(600, 640);
    document.documentElement.removeAttribute('data-touch');
    keyboard(350);
    expect(el.scrollBy).not.toHaveBeenCalled();
  });

  describe('when Safari moves the whole window up for it', () => {
    beforeEach(() => {
      screen.scale = 1;
      vi.stubGlobal('scrollTo', vi.fn(() => (screen.offsetTop = 0)));
    });

    it('puts the window back, so the toolbar stays, and moves the page instead', () => {
      field(600, 640);
      screen.offsetTop = 350;
      keyboard(350);
      expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
      expect(el.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 640 + 16 - 450 }));
      // Again while typing, as soon as Safari follows the cursor.
      screen.offsetTop = 40;
      screen.dispatchEvent(new Event('scroll'));
      expect(window.scrollTo).toHaveBeenCalledTimes(2);
    });

    it('leaves it to Safari when the field is too tall to fit, or outside the pages, or the screen is zoomed in', () => {
      const f = field(200, 780);
      screen.offsetTop = 350;
      keyboard(350);
      f.remove();
      const input = document.createElement('input');
      document.body.append(input);
      input.focus();
      keyboard(350);
      input.remove();
      field(600, 640);
      screen.scale = 2;
      keyboard(350);
      expect(window.scrollTo).not.toHaveBeenCalled();
    });
  });

  it('shows a note that hangs below the last page, although the page itself can move no further', () => {
    // A page from 100 to 780 with 20px below it, in a viewer that scrolls only as far as there is something to show.
    let scrolled = 0;
    const page = pagesEl.appendChild(document.createElement('div'));
    page.getBoundingClientRect = () => rect(100 - scrolled, 780 - scrolled)();
    const room = () => 780 + (parseFloat(pagesEl.style.paddingBottom) || 20) - 800;
    el.scrollBy = ((o: ScrollToOptions) => (scrolled = Math.min(room(), scrolled + o.top!))) as any;
    const note = document.createElement('textarea'); // it belongs to the viewer, not to the page
    note.getBoundingClientRect = () => rect(850 - scrolled, 900 - scrolled)();
    Object.defineProperty(note, 'offsetHeight', { value: 50 });
    el.append(note);
    note.focus();
    keyboard(350); // the screen is visible down to 450
    expect(note.getBoundingClientRect().bottom).toBeLessThanOrEqual(450);
  });

  it('finishes the text when the keyboard is closed with its own key', () => {
    const f = field(600, 640);
    keyboard(350);
    inFocus(false); // that key takes the page out of focus as well
    keyboard(0);
    expect(commitEdits).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(f);
    expect(pagesEl.style.paddingBottom).toBe('');
  });

  it('keeps the text open when a hardware keyboard takes over, or the keyboard never was up', () => {
    const f = field(600, 640);
    keyboard(350);
    keyboard(0);
    inFocus(false);
    keyboard(0);
    expect(commitEdits).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(f);
  });
});

describe('on the whole page', () => {
  const press = (type: string, target: Element, kind = 'touch') =>
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: kind, clientX: 5, clientY: 5 }));
  let button: HTMLElement;
  let input: HTMLInputElement;

  beforeAll(() => initTouch());
  beforeEach(() => {
    document.documentElement.setAttribute('data-touch', '');
    button = document.body.appendChild(document.createElement('button'));
    input = document.body.appendChild(document.createElement('input'));
  });
  afterEach(() => {
    document.documentElement.removeAttribute('data-touch');
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  describe('a field that a tap puts the cursor in', () => {
    const tap = () => {
      press('pointerdown', button);
      input.focus();
      const again = vi.spyOn(input, 'focus');
      button.click();
      return again;
    };
    it('asks for the keyboard again when the page itself was out of focus', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      expect(tap()).toHaveBeenCalledTimes(1);
    });
    it('does not when the page has the focus, since a second request stops a keyboard on its way up', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      expect(tap()).not.toHaveBeenCalled();
    });
    it('is left alone by a later tap somewhere else', () => {
      vi.spyOn(document, 'hasFocus').mockReturnValue(false);
      const again = tap();
      again.mockClear();
      press('pointerdown', button);
      button.click();
      expect(again).not.toHaveBeenCalled();
    });
  });

  describe('a hold', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const menu = vi.fn();
    beforeEach(() => {
      menu.mockClear();
      button.addEventListener('contextmenu', menu);
    });
    it('opens the menu', async () => {
      press('pointerdown', button);
      await wait(560);
      expect(menu).toHaveBeenCalledTimes(1);
      press('pointerup', button);
    });
    it('is not a quick tap that the page was too busy to see end', async () => {
      press('pointerdown', button);
      setTimeout(() => press('pointerup', button), 510); // the finger is up, but that event waits in line behind our timer
      const until = performance.now() + 650;
      while (performance.now() < until); // drawing a heavy page
      await wait(150);
      expect(menu).not.toHaveBeenCalled();
    });
    it('still counts when the page was busy and the finger is really down', async () => {
      press('pointerdown', button);
      const until = performance.now() + 650;
      while (performance.now() < until);
      await wait(150);
      expect(menu).toHaveBeenCalledTimes(1);
      press('pointerup', button);
    });
  });

  describe('a tap beside a dialog', () => {
    const open = () => {
      const closed = vi.fn();
      const d = dialog({ title: 'Question' });
      void d.result.then(closed);
      return { d, backdrop: document.querySelector<HTMLElement>('.ui-backdrop')! };
    };
    const isOpen = () => !!document.querySelector('.ui-dialog');

    it('closes it only at the end, or the rest of the tap would press what is underneath', () => {
      const { backdrop } = open();
      press('pointerdown', backdrop);
      press('pointerup', backdrop);
      expect(isOpen()).toBe(true);
      backdrop.click();
      expect(isOpen()).toBe(false);
    });
    it('closes it at once with a mouse', () => {
      const { backdrop } = open();
      press('pointerdown', backdrop, 'mouse');
      expect(isOpen()).toBe(false);
    });
    it('does not close it when the press began inside', () => {
      const { d, backdrop } = open();
      press('pointerdown', d.el);
      backdrop.click(); // what a browser sends when the finger slid from the dialog onto the backdrop
      expect(isOpen()).toBe(true);
      d.close();
    });
  });
});
