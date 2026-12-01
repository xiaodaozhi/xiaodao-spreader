// ============ 纯工具函数 ============

import { HEADER_HEIGHT, HEADER_WIDTH } from './constants';
import type { CellCoord } from './types';

/** 列号 → Excel 风格列标签 (0→A, 25→Z, 26→AA) */
export function colToLabel(col: number): string {
  let label = '';
  let n = col;
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

/** Excel 风格列标签 → 列号 (A→0, Z→25, AA→26) */
export function labelToCol(label: string): number {
  let col = 0;
  for (let i = 0; i < label.length; i++) {
    col = col * 26 + (label.toUpperCase().charCodeAt(i) - 64);
  }
  return col - 1;
}

/** 解析 CSS 尺寸值，返回像素数值或 null */
export function resolveSize(val: number | string | undefined): number | null {
  if (val == null) return null;
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const n = parseFloat(val);
    if (val.endsWith('%')) return null;
    return isNaN(n) ? null : n;
  }
  return null;
}

/** Quote spreadsheet fields that would otherwise become multiple cells or rows. */
export function serializeClipboardRows(rows: string[][]): string {
  return rows.map(row => row.map(value => (row.length === 1 && value === '') || /["\t\r\n]/.test(value)
    ? '"' + value.replace(/"/g, '""') + '"' : value).join('\t')).join('\n');
}

export function parseClipboardRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], value = '', quoted = false, endedRow = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    endedRow = false;
    if (ch === '"' && (quoted || !value)) {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === '\t') {
      row.push(value);
      value = '';
    } else if (!quoted && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
      endedRow = true;
    } else value += ch;
  }
  if (!endedRow) { row.push(value); rows.push(row); }
  return rows;
}

export async function writeClipboardText(text: string, html: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]);
      return true;
    }
  } catch { /* Try the synchronous browser copy event. */ }
  if (typeof document !== 'undefined') {
    let delivered = false;
    const copy = (e: ClipboardEvent) => {
      if (!e.clipboardData) return;
      e.preventDefault();
      e.clipboardData.setData('text/plain', text);
      e.clipboardData.setData('text/html', html);
      delivered = true;
    };
    document.addEventListener('copy', copy, true);
    try { if (document.execCommand('copy') && delivered) return true; }
    catch { /* A text-only clipboard can still accept the selection. */ }
    finally { document.removeEventListener('copy', copy, true); }
  }
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return false; }
}

/** 根据行列索引生成单元格标志符 */
export function cellKey(col: number, row: number): string {
  return `${col},${row}`;
}

/** 将单元格引用字符串转为坐标（如 "A1" → {col:0, row:0}） */
export function parseCellRef(ref: string, colCount: number, rowCount: number): CellCoord | null {
  const m = ref.match(/^\$?([A-Z]+)\$?(\d+)$/i);
  if (!m) return null;
  const col = labelToCol(m[1]!);
  const row = parseInt(m[2]!, 10) - 1;
  if (col < 0 || col >= colCount || row < 0 || row >= rowCount) return null;
  return { col, row };
}

/** 命中测试：根据 X 坐标二分查找所在列 */
export function hitTestCol(x: number, colPositions: number[], colCount: number): number {
  if (x < 0 || x >= colPositions[colCount]!) return -1;
  let lo = 0, hi = colCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (colPositions[mid]! <= x) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 命中测试：根据 Y 坐标二分查找所在行 */
export function hitTestRow(y: number, rowPositions: number[], rowCount: number): number {
  if (y < 0 || y >= rowPositions[rowCount]!) return -1;
  let lo = 0, hi = rowCount - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rowPositions[mid]! <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** 获取 canvas 相对坐标 */
export function getCanvasXY(
  e: MouseEvent,
  canvas: HTMLCanvasElement | null,
): { x: number; y: number } {
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  return { x: e.clientX - rect.left, y: e.clientY - rect.top };
}

/** 网格可视区域宽度（减去列头和滚动条） */
export function gridViewW(viewW: number, sbSize: number): number {
  return Math.max(0, viewW - HEADER_WIDTH - sbSize);
}

/** 网格可视区域高度（减去行头和滚动条） */
export function gridViewH(viewH: number, sbSize: number): number {
  return Math.max(0, viewH - HEADER_HEIGHT - sbSize);
}

// ============ 浮层边界 ============

/** 浮层可用的有效边界（视口坐标系）。
 *
 * 取「组件容器(boundaryEl)」∩「浏览器视口」的交集，两者都不能单独作为判据：
 *   - 浏览器视口：浮层 Teleport 到 body + position:fixed，挂在视口坐标系，越出视口一定看不见（硬边界）。
 *     但组件作为子组件嵌入宿主页面时只占页面一部分，纯视口判定会漏算两侧留白 → 越界盖住宿主内容。
 *   - 组件容器：嵌入场景下把浮层夹在表格可视区内。但容器可能大于视口（页面滚动、边缘在视口外），
 *     纯容器判定会把「其实已在视口外」当成有空间 → 浮层照样看不见。
 *
 * 取交集后：组件全屏时容器≈视口，自然退化为纯视口判定；boundaryEl 为空时同样退化为纯视口。
 */
export interface FloatBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 浏览器当前可见视口（client 坐标）。键盘打开时 visualViewport 高度会缩短。 */
export function getVisibleViewportBounds(): FloatBounds {
  const vv = window.visualViewport;
  const width = vv && vv.width > 0 ? vv.width : window.innerWidth;
  const height = vv && vv.height > 0 ? vv.height : window.innerHeight;
  const layoutWidth = getLayoutViewportWidth();
  const layoutHeight = getLayoutViewportHeight();
  const left = vv ? vv.offsetLeft : 0;
  const top = vv ? vv.offsetTop : 0;
  return {
    left: Math.max(0, Math.min(layoutWidth, left)),
    right: Math.max(0, Math.min(layoutWidth, left + width)),
    top: Math.max(0, Math.min(layoutHeight, top)),
    bottom: Math.max(0, Math.min(layoutHeight, top + height)),
  };
}

function getLayoutViewportWidth(): number {
  const clientWidth = typeof document !== 'undefined' ? document.documentElement?.clientWidth ?? 0 : 0;
  return clientWidth > 0 ? clientWidth : window.innerWidth;
}

function getLayoutViewportHeight(): number {
  const clientHeight = typeof document !== 'undefined' ? document.documentElement?.clientHeight ?? 0 : 0;
  return clientHeight > 0 ? clientHeight : window.innerHeight;
}

export function getFloatBounds(boundaryEl?: HTMLElement | null): FloatBounds {
  const viewport = getVisibleViewportBounds();
  const r = boundaryEl?.getBoundingClientRect() ?? null;
  if (!r) return viewport;
  return {
    left: Math.max(viewport.left, Math.min(viewport.right, r.left)),
    right: Math.max(viewport.left, Math.min(viewport.right, r.right)),
    top: Math.max(viewport.top, Math.min(viewport.bottom, r.top)),
    bottom: Math.max(viewport.top, Math.min(viewport.bottom, r.bottom)),
  };
}

/** 把「视口坐标 x」换算成 fixed 定位的 CSS `right` 值（相对视口右缘的偏移）。
 *  window.innerWidth 包含滚动条宽度，而 fixed 定位的布局视口不包含它，必须使用 clientWidth。 */
export function cssRightFromX(x: number): number {
  return getLayoutViewportWidth() - x;
}
