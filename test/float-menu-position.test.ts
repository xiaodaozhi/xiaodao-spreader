import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cssRightFromX, getFloatBounds, getVisibleViewportBounds } from '../src/components/spreader/core/utils';

interface MockWindow {
  innerWidth: number;
  innerHeight: number;
  visualViewport?: VisualViewport;
}

function withWindow(mock: MockWindow, run: () => void, clientWidth = mock.innerWidth, clientHeight = mock.innerHeight): void {
  const global = globalThis as unknown as {
    window?: MockWindow;
    document?: { documentElement?: { clientWidth: number; clientHeight: number } };
  };
  const previous = global.window;
  const previousDocument = global.document;
  Object.defineProperty(global, 'window', { configurable: true, value: mock });
  Object.defineProperty(global, 'document', {
    configurable: true,
    value: { documentElement: { clientWidth, clientHeight } },
  });
  try {
    run();
  } finally {
    if (previous === undefined) delete global.window;
    else Object.defineProperty(global, 'window', { configurable: true, value: previous });
    if (previousDocument === undefined) delete global.document;
    else Object.defineProperty(global, 'document', { configurable: true, value: previousDocument });
  }
}

function visualViewport(width: number, height: number, offsetLeft = 0, offsetTop = 0): VisualViewport {
  return { width, height, offsetLeft, offsetTop } as VisualViewport;
}

test('getFloatBounds uses the shortened visual viewport after the keyboard opens', () => {
  withWindow({
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: visualViewport(390, 480),
  }, () => {
    assert.deepEqual(getVisibleViewportBounds(), {
      left: 0,
      right: 390,
      top: 0,
      bottom: 480,
    });
    assert.equal(getFloatBounds().bottom, 480);
  });
});

test('getFloatBounds intersects a boundary with an offset visual viewport', () => {
  withWindow({
    innerWidth: 1024,
    innerHeight: 768,
    visualViewport: visualViewport(600, 500, 80, 120),
  }, () => {
    const boundary = {
      getBoundingClientRect: () => ({ left: 0, right: 1024, top: 0, bottom: 768 }),
    } as unknown as HTMLElement;
    assert.deepEqual(getFloatBounds(boundary), {
      left: 80,
      right: 680,
      top: 120,
      bottom: 620,
    });
  });
});

test('getFloatBounds falls back to the layout viewport without visualViewport', () => {
  withWindow({ innerWidth: 1024, innerHeight: 768 }, () => {
    assert.deepEqual(getVisibleViewportBounds(), {
      left: 0,
      right: 1024,
      top: 0,
      bottom: 768,
    });
  });
});

test('cssRightFromX uses the fixed layout viewport without scrollbar width', () => {
  withWindow({ innerWidth: 468, innerHeight: 768 }, () => {
    assert.equal(cssRightFromX(423), 9);
  }, 432);
});
