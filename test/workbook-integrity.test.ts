import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer, defineComponent, nextTick } from 'vue';
import { fullStack } from './workbook-fixture';
import { createInteractions } from '../src/components/spreader/composables/interactions';
import { adjustFormulaReferences, shiftFormulaRefs } from '../src/components/spreader/core/formula';
import { colToLabel, parseClipboardRows, serializeClipboardRows } from '../src/components/spreader/core/utils';
import { ARROW_SIZE, HEADER_HEIGHT, HEADER_WIDTH } from '../src/components/spreader/core/constants';
import type { SheetModelData } from '../src/components/spreader/core/types';

const a1 = { startRow: 0, endRow: 0, startCol: 0, endCol: 0 };
const flush = async () => { await nextTick(); await nextTick(); await nextTick(); };

test('mount, edit, replace and clear a controlled workbook', async t => {
  const { s, us, so, bm, modelData } = fullStack();
  const initial: SheetModelData = {
    name: 'Original', cells: { '0,0': { value: 'old' } },
    conditionalFormats: [{ id: 'cf', priority: 1, stopIfTrue: false, enabled: true, ranges: [a1], condition: { type: 'duplicate' }, format: { color: 'red' } }],
    rowOutlines: [{ id: 'row', axis: 'row', start: 1, end: 3, level: 1, collapsed: false }],
    columnOutlines: [{ id: 'col', axis: 'column', start: 1, end: 3, level: 1, collapsed: false }],
  };
  modelData.value = [initial];
  const input = modelData.value;
  const cleanups: (() => void)[] = [];
  for (const [key, value] of Object.entries({
    window: { addEventListener() {}, removeEventListener() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    cleanups.push(() => old ? Object.defineProperty(globalThis, key, old) : Reflect.deleteProperty(globalThis, key));
  }
  const renderer = createRenderer<object, object>({
    insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}), parentNode: () => null, nextSibling: () => null,
  });
  const app = renderer.createApp(defineComponent({ setup() {
    createInteractions(s, us, bm, so).setupLifecycle();
    return () => null;
  } }));
  app.mount({});
  t.after(() => { app.unmount(); cleanups.forEach(clean => clean()); });
  await flush();
  assert.equal(modelData.value, input);
  us.saveUndo();
  s.setCellValue(0, 0, 'edited');
  await flush();
  assert.equal(modelData.value[0]!.cells['0,0']!.value, 'edited');
  for (const key of ['conditionalFormats', 'rowOutlines', 'columnOutlines'] as const) {
    assert.deepEqual(modelData.value[0]![key], initial[key]);
  }
  assert.equal(us.undoStack.value.length, 1);
  modelData.value = [{ ...initial, name: 'Second', cells: { '0,0': { value: 'new' } } }];
  await flush();
  us.undo();
  assert.equal(s.getCellRaw(0, 0), 'new');
  assert.equal(s.conditionalFormats.length, 1);
  modelData.value = [];
  await flush();
  assert.equal(s.getCellRaw(0, 0), '');
  assert.equal(us.canRedo.value, false);
});

test('structural edits preserve sparse cells in arbitrary input order and rewrite references', () => {
  for (const axis of ['row', 'col'] as const) {
    const { s, so, us } = fullStack();
    const put = (i: number) => s.setCellValue(axis === 'col' ? i : 0, axis === 'row' ? i : 0, String(i));
    [3, 1, 2].forEach(put);
    us.saveUndo();
    if (axis === 'row') so.deleteRows(0, 0); else so.deleteCols(0, 0);
    assert.deepEqual([0, 1, 2].map(i => s.getCellRaw(axis === 'col' ? i : 0, axis === 'row' ? i : 0)), ['1', '2', '3']);
    us.undo();
    assert.equal(s.getCellRaw(0, 0), '');
    us.redo();
    assert.equal(s.getCellRaw(0, 0), '1');
  }
  const { s, so } = fullStack();
  s.setCellValue(0, 0, '7'); s.setCellValue(1, 0, '=$A$1*2');
  so.insertRows(0, 0);
  assert.equal(s.getCellRaw(1, 1), '=$A$2*2');
  assert.equal(s.getCellValue(1, 1), '14');
  assert.equal(adjustFormulaReferences('=SUM($A$2:A5)', 'row', 1, 2, false), '=SUM($A$2:A3)');
  assert.equal(adjustFormulaReferences('=A2', 'row', 1, 1, false), '=#REF!');
});

test('aggregate expressions ignore empty cells, propagate errors and preserve quoted references', () => {
  const { s } = fullStack();
  s.setCellValue(0, 0, '10');
  for (const [formula, expected] of [['=AVERAGE(A1:A2)', '10'], ['=SUM(A1)+SUM(A1:A2)', '20'], ['=SUM(B1:B2)', '#ERROR']]) {
    s.setCellValue(1, 0, formula!);
    assert.equal(s.getCellValue(1, 0), expected);
  }
  assert.equal(shiftFormulaRefs('=CONCATENATE("A1",A1)', 1, 1, 26, 200, colToLabel), '=CONCATENATE("A1",B2)');
});

test('clipboard TSV keeps embedded tabs, line breaks and quotes in their cells', () => {
  const rows = [['a\nb', 'a\tb', 'a"b'], ['z', '', ''], ['']];
  assert.deepEqual(parseClipboardRows(serializeClipboardRows(rows)), rows);
});

test('bulk replace validates the entire workbook and keeps notes on inactive sheets', async () => {
  const { s, so, fr, us } = fullStack();
  s.setCellValue(0, 0, 'yes');
  s.createDataValidation({ id: 'v', type: 'list', ranges: [a1], values: ['yes'], errorStyle: 'stop' });
  s.setCellNote(0, 0, 'source note');
  so.addSheet(); s.setCellValue(0, 0, 'yes');
  fr.scope.value = 'workbook'; fr.findText.value = 'yes'; fr.replaceText.value = 'no'; fr.recompute();
  const history = us.undoStack.value.length;
  await fr.replaceAll();
  assert.equal(us.undoStack.value.length, history);
  assert.equal(s.getCellRaw(0, 0), 'yes');
  so.switchSheet(0); s.removeDataValidation('v'); so.switchSheet(1);
  fr.recompute(); await fr.replaceAll(); so.switchSheet(0);
  assert.equal(s.getCellRaw(0, 0), 'no');
  assert.equal(s.getNote(0, 0)?.text, 'source note');
  us.undo(); so.switchSheet(0); assert.equal(s.getCellRaw(0, 0), 'yes');
});

test('sorting keeps the note with its source record, navigation skips a collapsed group', () => {
  const { s, so } = fullStack();
  s.setCellValue(0, 0, '2'); s.setCellValue(0, 1, '1'); s.setCellNote(0, 0, 'two');
  so.sortSelectedColumns('asc', { ...a1, endRow: 1 });
  assert.equal(s.getNote(1, 0)?.text, 'two');
  s.addRowGroup(1, 3); s.toggleOutline(s.getRowOutlines()[0]!.id);
  s.selectCell(0, 0); s.moveActive(0, 1);
  assert.equal(s.activeCell.value.row, 4);
});

test('clipboard provenance, cross-sheet styles and failed cuts', async t => {
  const { s, bm, so } = fullStack();
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const oldItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  let formats: Record<string, Blob> = {};
  let denied = false;
  class Item { constructor(readonly data: Record<string, Blob>) {} }
  Object.defineProperty(globalThis, 'ClipboardItem', { configurable: true, value: Item });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: {
    write: async ([item]: Item[]) => { if (denied) throw Error(); formats = item!.data; },
    read: async () => [{ types: Object.keys(formats), getType: async (type: string) => formats[type] }],
    writeText: async () => { throw Error(); },
  } } });
  t.after(() => {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
    if (oldItem) Object.defineProperty(globalThis, 'ClipboardItem', oldItem);
    else Reflect.deleteProperty(globalThis, 'ClipboardItem');
  });
  s.cells['0,0'] = { value: '=A2', styleId: s.registerStyle({ color: 'red' }) };
  s.selectCell(0, 0);
  assert.equal(await bm.copyToClipboard(), true);
  so.addSheet();
  s.registerStyle({ color: 'blue' });
  s.selectCell(1, 0); await bm.pasteFromClipboard();
  assert.equal(s.getCellRaw(1, 0), '=B2');
  assert.equal(s.resolveStyle(s.cells['1,0'])?.color, 'red');
  formats = { 'text/plain': new Blob(['=A2']) };
  s.selectCell(2, 0); await bm.pasteFromClipboard();
  assert.equal(s.getCellRaw(2, 0), '=A2');
  denied = true;
  await bm.cutSelected();
  assert.equal(s.getCellRaw(2, 0), '=A2');
});

test('one frozen row does not extend the body iteration interval during deep scrolling', t => {
  const { s, us, so, bm } = fullStack();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  s.setDims(26, 7000);
  const ui = createInteractions(s, us, bm, so);
  const graphics = new Proxy({ measureText: () => ({ width: 8 }) }, {
    get: (obj, key) => Reflect.get(obj, key) ?? (() => {}),
  });
  so.canvasRef.value = { getContext: () => graphics, style: {} } as unknown as HTMLCanvasElement;
  so.wrapperRef.value = { getBoundingClientRect: () => ({ width: 600, height: 300, left: 0, top: 0 }) } as HTMLDivElement;
  const rect = s.cellToScreenRect;
  let calls = 0;
  s.cellToScreenRect = (...args) => { calls++; return rect(...args); };
  s.freeze.rows = 1;
  ui.render();
  const atTop = calls;
  calls = 0;
  s.scrollY.value = s.rowPositions.value(5000)!;
  ui.render();
  assert.ok(atTop > 0 && calls <= atTop + 30, 'body traversal must remain bounded by viewport size');
});

test('scroll limits and frozen scrollbars use the drawable viewport at fractional sizes', () => {
  const { s, us, so, bm } = fullStack();
  s.setFreeze(6, 3);
  const ui = createInteractions(s, us, bm, so);
  for (const [w, h] of [[310.5, 170.25], [148.5, 64.25], [51.5, 31.25]] as const) {
    Object.assign(so.viewSize, { w, h });
    assert.equal(so.maxScrollX.value, s.totalWidth.value - Math.max(0, w - HEADER_WIDTH));
    assert.equal(so.maxScrollY.value, s.totalHeight.value - Math.max(0, h - HEADER_HEIGHT));
    s.scrollX.value = so.maxScrollX.value;
    s.scrollY.value = so.maxScrollY.value;
    assert.equal(ui.hScrollbarLeft.value + 2 * ARROW_SIZE + ui.hTrackW.value, w);
    assert.equal(ui.vScrollbarTop.value + 2 * ARROW_SIZE + ui.vTrackH.value, h);
    assert.ok(ui.hThumbW.value > 0 && ui.hThumbL.value > 0);
    assert.ok(ui.vThumbH.value > 0 && ui.vThumbT.value > 0);
    assert.equal(ui.hThumbL.value + ui.hThumbW.value, ui.hTrackW.value);
    assert.equal(ui.vThumbT.value + ui.vThumbH.value, ui.vTrackH.value);
  }
});

test('dragging past either end of a scrollbar extends only that axis once', t => {
  const { s, us, so, bm } = fullStack();
  const events = new EventTarget();
  for (const [key, value] of Object.entries({ document: events, requestAnimationFrame: () => 0 })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  const ui = createInteractions(s, us, bm, so);
  const move = (distance: number) => events.dispatchEvent(Object.assign(new Event('mousemove'), {
    clientX: distance, clientY: distance,
  }));
  const start = Object.assign(new Event('mousedown'), { clientX: 0, clientY: 0 }) as MouseEvent;
  const originalCols = s.colCount;
  const originalRows = s.rowCount;
  ui.onVStart(start);
  move(1200);
  const expandedRows = s.rowCount;
  assert.ok(expandedRows > originalRows);
  for (let distance = 1300; distance <= 4000; distance += 100) move(distance);
  assert.equal(s.rowCount, expandedRows);
  assert.equal(s.colCount, originalCols);
  events.dispatchEvent(new Event('mouseup'));

  ui.onHStart(start);
  move(1200);
  const expandedCols = s.colCount;
  assert.ok(expandedCols > originalCols);
  for (let distance = 1300; distance <= 4000; distance += 100) move(distance);
  assert.equal(s.colCount, expandedCols);
  assert.equal(s.rowCount, expandedRows);
  events.dispatchEvent(new Event('mouseup'));
});

test('cell text retains its edges after centered headers are painted on the same canvas', t => {
  const { s, us, so, bm } = fullStack();
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  s.setCellValue(0, 0, '项目');
  const right = s.registerStyle({ textAlign: 'right' });
  s.cells['1,0'] = { value: '100%', styleId: right };
  s.cells['1,1'] = { value: '75%', styleId: right };
  s.setCellValue(2, 0, '0');
  s.cells['2,1'] = { value: '96', styleId: s.registerStyle({ fontWeight: 'bold' }) };
  s.cells['0,2'] = { value: '合并项目', styleId: s.registerStyle({ textAlign: 'center' }) };
  s.merges['0,2'] = { startCol: 0, endCol: 1, startRow: 2, endRow: 2 };

  const painted = new Map<string, { left: number; right: number }>();
  const stack: CanvasTextAlign[] = [];
  const state = {
    textAlign: 'start' as CanvasTextAlign,
    save() { stack.push(this.textAlign); },
    restore() { this.textAlign = stack.pop()!; },
    measureText(value: string) { return { width: value.length * 10 }; },
    fillText(value: string, x: number) {
      const { width } = this.measureText(value);
      const left = this.textAlign === 'center' ? x - width / 2 : this.textAlign === 'right' ? x - width : x;
      painted.set(value, { left, right: left + width });
    },
  };
  const ctx = new Proxy(state, { get: (obj, key) => Reflect.get(obj, key) ?? (() => {}) });
  so.canvasRef.value = { getContext: () => ctx, style: {} } as unknown as HTMLCanvasElement;
  so.wrapperRef.value = { getBoundingClientRect: () => ({ width: 600, height: 300 }) } as HTMLDivElement;
  const ui = createInteractions(s, us, bm, so);
  for (let frame = 0; frame < 2; frame++) {
    painted.clear();
    ui.render();
    const a1 = s.cellToScreenRect(0, 0), b1 = s.cellToScreenRect(0, 1);
    assert.equal(painted.get('项目')?.left, a1.x + 5);
    assert.equal(painted.get('100%')?.right, b1.x + b1.width - 5);
    assert.equal(painted.get('75%')?.right, b1.x + b1.width - 5);
    const c1 = s.cellToScreenRect(0, 2);
    assert.equal(painted.get('0')?.right, c1.x + c1.width - 5);
    assert.equal(painted.get('96')?.right, c1.x + c1.width - 5);
    const merged = painted.get('合并项目')!;
    assert.equal((merged.left + merged.right) / 2, (a1.x + b1.x + b1.width) / 2);
    const header = painted.get('A')!;
    assert.equal((header.left + header.right) / 2, a1.x + a1.width / 2);
  }
});
