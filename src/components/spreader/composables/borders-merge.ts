/**
 * 边框 / 合并 / 剪贴板 / 计算 组合层（依赖 Vue，不做渲染）。
 * 承载工具栏与右键菜单发起的操作：按边设置边框（颜色、线型、owner 标记）、
 * 合并拆分单元格、复制 / 剪切 / 粘贴、选区求和 / 平均 / 计数。
 */
import { ref, computed, type Ref, type ComputedRef } from 'vue';
import { t } from '../core/constants';
import { colToLabel, writeClipboardText, parseClipboardRows, serializeClipboardRows } from '../core/utils';
import { clearEvalCache, parseFormulaRefs, shiftFormulaRefs } from '../core/formula';
import type { CoreState } from './core-state';
import type { UndoStylesState } from './undo-styles';
import type { BorderType } from '../core/border-icon';
import type { MergeType } from '../core/constants';
import type { SelectionRange, BorderStyle, BorderSide, DataValidationRule } from '../core/types';
import { translateDvRange } from '../core/data-validation';
import { setCellBorderSide as _setCellBorderSidePool } from '../core/border-pool';
import {
  forceAllSidesBorder,
  forceBorderSide,
  forEachBorderTarget,
  planBorderColorChanges,
  planBorderStyleChanges,
  resolveSelectionBorderColor,
  resolveSelectionBorderLineStyle,
  BORDER_SIDE_KEYS,
  type BorderSideKey,
} from '../core/border-color';
import type { BorderLineStyle } from '../core/border-style';

// ============ 共享 BordersMerge 接口 ============
export interface BordersMergeState {
  // 边框
  cachedBorder: Ref<BorderType>;
  /** 当前色板选中的边框颜色；'' 表示「自动」（渲染回退到主题默认边框色） */
  cachedBorderColor: Ref<string>;
  /** 当前笔刷线型（solid/dashed/dotted）；作为「边框绘制/应用操作」的默认线型 */
  cachedBorderLineStyle: Ref<BorderLineStyle>;
  /** 当前选区在「当前边框类型作用域」内的统一边框颜色；混合或无线条时返回 '' */
  selBorderColor: ComputedRef<string>;
  /** 当前选区在「当前边框类型作用域」内的统一边框线型；混合或无线条时返回 '' */
  selBorderLineStyle: ComputedRef<string>;
  borderMenuOpen: Ref<boolean>;
  onBorderChange: (bt: BorderType) => void;
  onBorderColorChange: (color: string) => void;
  /** 选择线型：更新默认线型 + 立即改选区已存在边框（不创建新边框） */
  onBorderLineStyleChange: (style: BorderLineStyle) => void;
  setCellBorderSide: (col: number, row: number, side: 'top' | 'right' | 'bottom' | 'left', borderSide: BorderSide | undefined) => void;
  applyBorderToCell: (col: number, row: number, border: BorderStyle) => void;
  applyCachedBorder: () => void;
  cellBorderWidth: (col: number, row: number, side: 'Top' | 'Bottom' | 'Left' | 'Right') => number;

  // 合并单元格
  mergeMenuOpen: Ref<boolean>;
  onMergeMenuToggle: (v: boolean) => void;
  removeOverlappingMerges: (sC: number, sR: number, eC: number, eR: number) => void;
  mergeAndCenter: () => void;
  mergeAcross: () => void;
  mergeCells: () => void;
  unmergeCells: () => void;
  onApplyMerge: () => void;
  onMergeChange: (v: MergeType) => void;

  // 剪贴板
  copySourceRange: SelectionRange | null;
  copySourceStyles: number[][];
  captureStyles: (cS: number, cE: number, rS: number, rE: number) => void;
  /** 复制选区与源选区相交的数据验证规则（相对源选区左上角归一化，便于粘贴平移） */
  captureDataValidations: (cS: number, cE: number, rS: number, rE: number) => void;
  setCellWithStyle: (c: number, r: number, val: string, styleId: number | null) => void;
  copyToClipboard: () => Promise<boolean>;
  copyRowCol: () => void;
  pasteFromClipboard: (data?: DataTransfer | null) => Promise<void>;
  cutSelected: () => Promise<void>;
  clearSelected: () => void;

  // 求和
  sumSelected: () => void;
  // 平均值
  avgSelected: () => void;
  // 计数
  countSelected: () => void;

  // 计算下拉框
  calcMenuOpen: Ref<boolean>;
  onCalcMenuToggle: (v: boolean) => void;
  onCalcSum: () => void;
  onCalcAvg: () => void;
  onCalcCount: () => void;
}

export function createBordersMerge(
  s: CoreState,
  us: UndoStylesState,
): BordersMergeState {
  // ============ 边框 ============
  const cachedBorder = ref<BorderType>('none');
  /** 当前色板选中的边框颜色；'' = 自动（渲染回退到主题默认边框色） */
  const cachedBorderColor = ref('');
  /** 当前笔刷线型：作为「边框绘制/应用操作」的默认线型（solid/dashed/dotted） */
  const cachedBorderLineStyle = ref<BorderLineStyle>('solid');
  const borderMenuOpen = ref(false);

  /** 读取某 grid 坐标某条边的 BorderSide（合并区统一重定向到锚点） */
  function getCellBorderSideNew(col: number, row: number, side: BorderSideKey): BorderSide | undefined {
    if (col < 0 || row < 0 || col >= s.colCount || row >= s.rowCount) return undefined;
    const m = s.findMerge(col, row);
    return s.getCellBorderSide(s.cells[m ? m.anchor : s.cellKey(col, row)], side);
  }

  function setCellBorderSideNew(col: number, row: number, side: 'top' | 'right' | 'bottom' | 'left', borderSide: BorderSide | undefined) {
    if (col < 0 || row < 0 || col >= s.colCount || row >= s.rowCount) return;
    // 如果目标 cell 在 merge 内部，重定向到 merge anchor
    const m = s.findMerge(col, row);
    const targetKey = m ? m.anchor : s.cellKey(col, row);
    if (!s.cells[targetKey] && !borderSide) return;
    const cell = { ...(s.cells[targetKey] ?? { value: '' }) };
    _setCellBorderSidePool(cell, side, borderSide, s.styles, {
      get: (id) => s.resolveBorder(id),
      getId: (b) => s.registerBorder(b),
    }, s.registerStyle);
    s.cells[targetKey] = cell;
  }

  function applyBorderToCell(col: number, row: number, border: BorderStyle) {
    const m = s.findMerge(col, row);
    const k = m ? m.anchor : s.cellKey(col, row);
    const val = s.cells[k]?.value ?? '';
    const st = s.resolveStyle(s.cells[k]) ? { ...s.resolveStyle(s.cells[k])! } : {};
    const borderId = s.registerBorder(border);
    if (borderId > 0) {
      st.borderId = borderId;
    } else {
      delete st.borderId;
    }
    // 清理旧版边框属性
    delete st.borderTopWidth;
    delete st.borderBottomWidth;
    delete st.borderLeftWidth;
    delete st.borderRightWidth;
    delete st.borderColor;
    if (val === '' && !Object.keys(st).length) s.delCell(k);
    else {
      const styleId = s.registerStyle(st);
      s.cells[k] = { value: val, styleId: styleId || undefined };
    }
  }

  /**
   * 应用一个「边框类型」操作（下框线 / 外框 / 全部 / 无 等）。
   *
   * 与颜色的关系（Excel 行为）：每条命中的边都用「当前笔刷色」覆盖，
   * 无论该边原来有没有颜色、是什么颜色；色板为「自动」（''）时删除 color 字段，
   * 渲染回退到主题默认边框色（defaultBorderColor）。
   *  - 该边原本不存在 → 创建出来并上当前笔刷色；
   *  - 该边原本存在（含其他颜色）→ 整体覆盖为当前笔刷色 + 当前线宽；
   *  - 仅线型样式（虚线等）保留，不强制改。
   * 颜色选择器（onBorderColorChange）走另一条路径，只改色不动线型、且不创建新边框。
   */
  function onBorderChange(bt: BorderType) {
    if (!s.editable.value) return;
    cachedBorder.value = bt;
    const sel = s.selection.value;
    if (!sel) return;
    us.saveUndo();

    const { startCol: sC, startRow: sR, endCol: eC, endRow: eR } = sel;
    const range: SelectionRange = { startCol: sC, startRow: sR, endCol: eC, endRow: eR };
    // 当前笔刷色：'' = 自动（渲染回退到主题默认边框色）
    const penColor = cachedBorderColor.value || undefined;
    const getSide = (col: number, row: number, side: BorderSideKey) => getCellBorderSideNew(col, row, side);

    if (bt === 'none') {
      // 清除：每个 cell 独立清除四边（清空即移除 side，owner 标记随之消失）
      for (let c = sC; c <= eC; c++) {
        for (let r = sR; r <= eR; r++) {
          const m = s.findMerge(c, r);
          if (m && (c !== m.range.startCol || r !== m.range.startRow)) continue;
          applyBorderToCell(c, r, {});
        }
      }
    } else if (bt === 'all') {
      // 整格替换：四边全设，统一用当前笔刷色（覆盖原有颜色，Excel 行为）
      for (let c = sC; c <= eC; c++) {
        for (let r = sR; r <= eR; r++) {
          const m = s.findMerge(c, r);
          if (m && (c !== m.range.startCol || r !== m.range.startRow)) continue;
          const b = forceAllSidesBorder(c, r, 1, penColor, getSide, cachedBorderLineStyle.value);
          // 标记 owner：本次操作显式写入的边界边，公共边解析时优先于相邻单元格旧 border
          for (const sk of BORDER_SIDE_KEYS) if (b[sk]) b[sk]!.owner = true;
          applyBorderToCell(c, r, b);
        }
      }
    } else {
      // 作用边枚举统一走 core 的 forEachBorderTarget，避免这里再抄一份边界规则
      const width = bt === 'thickOuter' ? 2 : 1;
      forEachBorderTarget(bt, range, ({ col, row, side }) => {
        const cur = getSide(col, row, side);
        // 标记 owner：选区外框/上边框/左边框等边界边，本次操作显式写入 → 公共边解析优先
        const nb = forceBorderSide(cur, width, penColor, cachedBorderLineStyle.value);
        nb.owner = true;
        setCellBorderSideNew(col, row, side, nb);
      });
    }

    s.scheduleRender?.();
    s.emitModelData?.();
  }

  /**
   * 应用一个「边框颜色」操作。
   *
   * 沿用当前边框类型（cachedBorder）的作用边集合，但只给「已经存在」的边上色：
   *  - 不存在的边框不会被创建出来；
   *  - 每条实际边独立更新，相邻单元格共享边各改各的，
   *    渲染时仍由 resolveSharedBorder 按既有冲突规则决定最终显示色，不会互相覆盖；
   *  - width / style 原样保留，颜色与线型互不干扰。
   */
  function onBorderColorChange(color: string) {
    if (!s.editable.value) return;
    cachedBorderColor.value = color;
    const sel = s.selection.value;
    if (!sel) return;
    const range: SelectionRange = {
      startCol: Math.min(sel.startCol, sel.endCol),
      startRow: Math.min(sel.startRow, sel.endRow),
      endCol: Math.max(sel.startCol, sel.endCol),
      endRow: Math.max(sel.startRow, sel.endRow),
    };
    // 作用边枚举策略（修复「示例单元格已带边框却改色无效」问题）：
    //  - 已选定具体边框类型（pen ≠ none）→ 沿用该类型（需求：沿用当前边框类型）；
    //  - pen 为 none（例如直接选中已带边框的示例单元格，尚未选过边框类型）→
    //    作用于选区内「所有已存在的边」，这样才能给既有边框改色。
    // 两种情况下 planBorderColorChanges 都只命中已存在边框、不新建边框。
    const enumerate: BorderType = cachedBorder.value === 'none' ? 'all' : cachedBorder.value;
    // 先出计划再落盘：没有任何实际改动时不污染撤销栈
    const writes = planBorderColorChanges(
      enumerate,
      range,
      color,
      (col, row, side) => getCellBorderSideNew(col, row, side),
    );
    if (writes.length === 0) return;
    us.saveUndo();
    for (const w of writes) {
      // 标记 owner：本次改色操作显式命中的边，公共边解析时优先于相邻单元格旧 border
      w.next.owner = true;
      setCellBorderSideNew(w.col, w.row, w.side, w.next);
    }
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  /**
   * 应用一个「边框线型」操作（与颜色子菜单同构：先更新默认线型，再立即作用于已存在边框）。
   *
   * 与颜色的关系（同样满足解耦与「不创建」约束）：
   *  - 仅更新默认线型 cachedBorderLineStyle，供后续左/右/上/下/外框/全部等操作使用；
   *  - 同时沿用当前边框类型（cachedBorder）的作用边集合，给「已经存在」的边改线型：
   *      · 不存在的边框不会被创建出来（满足「单独选线型不创建边框」）；
   *      · 每条实际边独立更新，相邻单元格共享边各改各的，互不同步；
   *      · width / color 原样保留，线型与颜色互不干扰。
   */
  function onBorderLineStyleChange(style: BorderLineStyle) {
    if (!s.editable.value) return;
    cachedBorderLineStyle.value = style;
    const sel = s.selection.value;
    if (!sel) return;
    const range: SelectionRange = {
      startCol: Math.min(sel.startCol, sel.endCol),
      startRow: Math.min(sel.startRow, sel.endRow),
      endCol: Math.max(sel.startCol, sel.endCol),
      endRow: Math.max(sel.startRow, sel.endRow),
    };
    // 作用边枚举策略与颜色子菜单一致：pen ≠ none 沿用该类型，否则作用于所有已存在边
    const enumerate: BorderType = cachedBorder.value === 'none' ? 'all' : cachedBorder.value;
    // 先出计划再落盘：没有任何实际改动时不污染撤销栈
    const writes = planBorderStyleChanges(
      enumerate,
      range,
      style,
      (col, row, side) => getCellBorderSideNew(col, row, side),
    );
    if (writes.length === 0) {
      // 即使没有已存在边框可改，默认线型也已更新；刷新渲染以反映菜单高亮（无数据变化）
      s.scheduleRender?.();
      return;
    }
    us.saveUndo();
    for (const w of writes) {
      // 标记 owner：本次改线型操作显式命中的边，公共边解析时优先于相邻单元格旧 border
      w.next.owner = true;
      setCellBorderSideNew(w.col, w.row, w.side, w.next);
    }
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  /** 当前选区边框的统一颜色（用于边框下拉菜单里的色板高亮）：
   *  - pen ≠ none 时只统计该类型的作用边；
   *  - pen = none（直接选中已带边框的示例单元格）时统计选区内所有已存在的边；
   *  混合 / 无线条时返回 ''（UI 按未选中处理）。 */
  const selBorderColor = computed<string>(() => {
    const sel = s.selection.value;
    if (!sel) return '';
    const bt: BorderType = cachedBorder.value === 'none' ? 'all' : cachedBorder.value;
    return resolveSelectionBorderColor(
      bt,
      sel,
      (col, row, side) => getCellBorderSideNew(col, row, side),
    ) ?? '';
  });

  /** 当前选区边框的统一线型（用于边框下拉菜单里线型子菜单的高亮）：
   *  - pen ≠ none 时只统计该类型的作用边；pen = none 时统计选区内所有已存在的边；
   *  混合 / 无线条时返回 ''（UI 按未选中处理）。 */
  const selBorderLineStyle = computed<string>(() => {
    const sel = s.selection.value;
    if (!sel) return '';
    const bt: BorderType = cachedBorder.value === 'none' ? 'all' : cachedBorder.value;
    return resolveSelectionBorderLineStyle(
      bt,
      sel,
      (col, row, side) => getCellBorderSideNew(col, row, side),
    ) ?? '';
  });

  function applyCachedBorder() {
    if (!s.editable.value) return;
    onBorderChange(cachedBorder.value);
  }

  function cellBorderWidth(col: number, row: number, side: 'Top' | 'Bottom' | 'Left' | 'Right'): number {
    const sideLower = side.toLowerCase() as 'top' | 'bottom' | 'left' | 'right';
    const m = s.findMerge(col, row);
    if (m) {
      // 只有处于 merge 边界时才返回 anchor 的对应边
      if (sideLower === 'top' && row !== m.range.startRow) return 0;
      if (sideLower === 'bottom' && row !== m.range.endRow) return 0;
      if (sideLower === 'left' && col !== m.range.startCol) return 0;
      if (sideLower === 'right' && col !== m.range.endCol) return 0;
      const bs = s.getCellBorderSide(s.cells[m.anchor], sideLower);
      return bs?.width ?? 0;
    }
    const bs = s.getCellBorderSide(s.cells[s.cellKey(col, row)], sideLower);
    return bs?.width ?? 0;
  }

  // ============ 合并单元格 ============
  const mergeMenuOpen = ref(false);

  function onMergeMenuToggle(v: boolean) {
    mergeMenuOpen.value = v;
    if (v) {
      us.textColorMenuOpen.value = false;
      us.fillColorMenuOpen.value = false;
      borderMenuOpen.value = false;
      us.fontSizeMenuOpen.value = false;
    }
  }

  function removeOverlappingMerges(sC: number, sR: number, eC: number, eR: number) {
    const toRemove: string[] = [];
    for (const key in s.merges) {
      const m = s.merges[key];
      if (!m) continue;
      if (m.startCol <= eC && m.endCol >= sC && m.startRow <= eR && m.endRow >= sR) {
        toRemove.push(key);
      }
    }
    for (const key of toRemove) Reflect.deleteProperty(s.merges, key);
  }

  function mergeAndCenter() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel || (sel.startCol === sel.endCol && sel.startRow === sel.endRow)) return;
    us.saveUndo();
    removeOverlappingMerges(sel.startCol, sel.startRow, sel.endCol, sel.endRow);
    const anchorKey = s.cellKey(sel.startCol, sel.startRow);
    const anchorVal = s.cells[anchorKey]?.value ?? '';
    for (let c = sel.startCol; c <= sel.endCol; c++) {
      for (let r = sel.startRow; r <= sel.endRow; r++) {
        if (c === sel.startCol && r === sel.startRow) continue;
        s.clearCellsInRange(c, c, r, r);
      }
    }
    const anchorSt = s.resolveStyle(s.cells[anchorKey]) ? { ...s.resolveStyle(s.cells[anchorKey])! } : {};
    anchorSt.textAlign = 'center';
    const anchorStyleId = s.registerStyle(anchorSt);
    s.cells[anchorKey] = { value: anchorVal, styleId: anchorStyleId || undefined };
    s.merges[anchorKey] = { startCol: sel.startCol, startRow: sel.startRow, endCol: sel.endCol, endRow: sel.endRow };
    s.selectCell(sel.startCol, sel.startRow);
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  function mergeAcross() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel || sel.startCol === sel.endCol) return;
    us.saveUndo();
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      removeOverlappingMerges(sel.startCol, r, sel.endCol, r);
      const anchorKey = s.cellKey(sel.startCol, r);
      const _anchorVal = s.cells[anchorKey]?.value ?? '';
      for (let c = sel.startCol + 1; c <= sel.endCol; c++) {
        s.clearCellsInRange(c, c, r, r);
      }
      s.merges[anchorKey] = { startCol: sel.startCol, startRow: r, endCol: sel.endCol, endRow: r };
    }
    s.selectRange(sel.startCol, sel.startRow, sel.endCol, sel.endRow);
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  function mergeCells() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel || (sel.startCol === sel.endCol && sel.startRow === sel.endRow)) return;
    us.saveUndo();
    removeOverlappingMerges(sel.startCol, sel.startRow, sel.endCol, sel.endRow);
    const anchorKey = s.cellKey(sel.startCol, sel.startRow);
    const _anchorVal = s.cells[anchorKey]?.value ?? '';
    for (let c = sel.startCol; c <= sel.endCol; c++) {
      for (let r = sel.startRow; r <= sel.endRow; r++) {
        if (c === sel.startCol && r === sel.startRow) continue;
        s.clearCellsInRange(c, c, r, r);
      }
    }
    s.merges[anchorKey] = { startCol: sel.startCol, startRow: sel.startRow, endCol: sel.endCol, endRow: sel.endRow };
    s.selectCell(sel.startCol, sel.startRow);
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  function unmergeCells() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel) return;
    us.saveUndo();
    removeOverlappingMerges(sel.startCol, sel.startRow, sel.endCol, sel.endRow);
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  function onApplyMerge() {
    const sel = s.selection.value;
    if (!sel) return;
    const m = s.findMerge(sel.startCol, sel.startRow);
    if (m && sel.startCol === m.range.startCol && sel.startRow === m.range.startRow
      && sel.endCol === m.range.endCol && sel.endRow === m.range.endRow) {
      unmergeCells();
    } else {
      mergeAndCenter();
    }
  }

  function onMergeChange(v: MergeType) {
    switch (v) {
      case 'mergeCenter':
        mergeAndCenter();
        break;
      case 'mergeAcross':
        mergeAcross();
        break;
      case 'mergeCells':
        mergeCells();
        break;
      case 'unmergeCells':
        unmergeCells();
        break;
    }
  }

  // ============ 剪贴板 ============
  let copySourceStyles: number[][] = [];
  /** 复制时携带的数据验证规则：ranges 已裁剪到源选区内（绝对坐标） */
  let copySourceValidations: DataValidationRule[] = [];

  /**
   * 复制「完整单元格」时携带数据验证规则（Excel 语义：普通粘贴会覆盖目标区域的验证）。
   * 仅记录与源选区相交的部分，粘贴时按目标位置平移。
   */
  function captureDataValidations(cS: number, cE: number, rS: number, rE: number) {
    copySourceValidations = [];
    const src: SelectionRange = { startCol: cS, endCol: cE, startRow: rS, endRow: rE };
    for (const { rule, range } of s.getDataValidationsInRange(src)) {
      copySourceValidations.push({ ...rule, ranges: [{ ...range }] });
    }
  }

  function captureStyles(cS: number, cE: number, rS: number, rE: number) {
    copySourceStyles = [];
    for (let r = rS; r <= rE; r++) {
      const row: number[] = [];
      for (let c = cS; c <= cE; c++) {
        const cell = s.cells[s.cellKey(c, r)];
        row.push(cell?.styleId ?? 0);
      }
      copySourceStyles.push(row);
    }
  }

  function setCellWithStyle(c: number, r: number, val: string, styleId: number | null) {
    const k = s.cellKey(c, r);
    clearEvalCache();
    if (val === '' || val == null) {
      s.formulaDeps.clear(k);
      if (styleId && styleId > 0) {
        s.cells[k] = { value: '', styleId };
      } else {
        s.delCell(k);
      }
      s.formulaDeps.markDirty(k);
      return;
    }
    s.cells[k] = { value: val, styleId: styleId && styleId > 0 ? styleId : undefined };
    if (val.startsWith('=')) {
      s.formulaDeps.set(k, parseFormulaRefs(val.slice(1), s.colCount, s.rowCount));
    } else {
      s.formulaDeps.clear(k);
    }
    s.formulaDeps.markDirty(k);
  }

  async function copyToClipboard() {
    const sel = s.selection.value;
    if (!sel) return false;
    const rows: string[][] = [];
    for (let r = sel.startRow; r <= sel.endRow; r++) {
      const row: string[] = [];
      for (let c = sel.startCol; c <= sel.endCol; c++) row.push(s.getCellRaw(c, r));
      rows.push(row);
    }
    const range = { ...sel };
    captureStyles(sel.startCol, sel.endCol, sel.startRow, sel.endRow);
    captureDataValidations(sel.startCol, sel.endCol, sel.startRow, sel.endRow);
    const token = 'spreader-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
    const snapshot = { token, range, rows, styles: copySourceStyles,
      pool: [...s.styles], borders: [...s.borders], validations: copySourceValidations };
    const escape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = '<table id="' + token + '">' + rows.map(row =>
      '<tr>' + row.map(v => '<td>' + escape(v) + '</td>').join('') + '</tr>').join('') + '</table>';
    if (!await writeClipboardText(serializeClipboardRows(rows), html)) {
      if (typeof window !== 'undefined') window.alert(t(s.locale.value, 'clipboardWriteFailed'));
      return false;
    }
    copied = snapshot;
    return true;
  }

  type CopySnapshot = {
    token: string; range: SelectionRange; rows: string[][]; styles: number[][];
    pool: typeof s.styles; borders: typeof s.borders; validations: DataValidationRule[];
  };
  let copied: CopySnapshot | undefined;

  async function pasteFromClipboard(data?: DataTransfer | null) {
    if (!s.editable.value) return;
    const epoch = s.sheetEpoch;
    const ac = { ...s.activeCell.value };
    let text = '', html = '';
    try {
      if (data) {
        if (!Array.from(data.types).includes('text/plain')) return;
        text = data.getData('text/plain');
        html = data.getData('text/html');
      } else if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        const item = items.find(i => i.types.includes('text/plain'));
        if (!item) return;
        text = await (await item.getType('text/plain')).text();
        if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
      } else text = await navigator.clipboard.readText();
    } catch {
      return;
    }
    if (!s.editable.value || epoch !== s.sheetEpoch) return;
    const source = copied && html.includes('id="' + copied.token + '"') ? copied : undefined;
    const src = source?.range;
    const rows = source?.rows ?? parseClipboardRows(text);
    const maxCols = rows.reduce((n, row) => Math.max(n, row.length), 0);
    const targetCol = ac.col + maxCols - 1, targetRow = ac.row + rows.length - 1;

    // ---- 1. 先整体解析出待写入内容（不落盘），供数据验证做原子校验 ----
    const jobs: { c: number; r: number; val: string; styleId: number | null }[] = [];
    for (let r = 0; r < rows.length; r++) {
      const cs = rows[r]!;
      for (let c = 0; c < cs.length; c++) {
        const tc = ac.col + c;
        const tr = ac.row + r;
        let val = cs[c]!;
        if (val.startsWith('=') && src) {
          val = shiftFormulaRefs(
            val,
            tc - (src.startCol + c),
            tr - (src.startRow + r),
            Math.max(s.colCount, targetCol + 1), Math.max(s.rowCount, targetRow + 1), colToLabel,
          );
        }
        const srcStyle = source?.styles[r]?.[c] ?? null;
        jobs.push({ c: tc, r: tr, val, styleId: srcStyle });
      }
    }

    // ---- 2. 数据验证：整次 Paste 作为一次原子操作 ----
    // 存在 Stop 级非法数据 → 整次取消，绝不产生部分写入；Warning/Information 由用户确认后决定。
    const vRes = s.validateCells(jobs.map((j) => ({ col: j.c, row: j.r, value: j.val })));
    if (!vRes.valid) {
      const action = await s.confirmInvalidValue(vRes, ac.col, ac.row);
      if (action !== 'continue' || vRes.severity === 'stop' || !s.editable.value || epoch !== s.sheetEpoch) return;
    }

    // ---- 3. 落盘：单元格值 + 样式 +（内部复制时）数据验证规则 ----
    us.saveUndo();
    s.ensureCapacity(targetCol, targetRow);
    for (const j of jobs) {
      if (source && j.styleId !== null) {
        const style = { ...source.pool[j.styleId] };
        const border = style.borderId && source.borders[style.borderId];
        if (border) style.borderId = s.registerBorder(border);
        setCellWithStyle(j.c, j.r, j.val, s.registerStyle(style));
      }
      else s.setCellValue(j.c, j.r, j.val);
    }
    s.invalidateConditionalFormatCache?.();
    s.invalidateDataValidationCache?.();
    if (src && source && source.validations.length > 0) {
      // 完整单元格粘贴：按目标位置平移后覆盖目标区域的验证规则
      const dCol = ac.col - src.startCol;
      const dRow = ac.row - src.startRow;
      const target: SelectionRange = {
        startCol: ac.col,
        endCol: ac.col + maxCols - 1,
        startRow: ac.row,
        endRow: ac.row + rows.length - 1,
      };
      const moved = source.validations.map((rule) => ({
        ...rule,
        ranges: rule.ranges.map((rg) => translateDvRange(rg, dCol, dRow)),
      }));
      // 规则区域裁剪到实际粘贴矩形内（不齐的多行文本不会越界写入）
      s.applyDataValidationsToRange(moved, target, { silent: true });
      s.invalidateDataValidationCache();
    }
  }

  async function cutSelected() {
    const sel = s.selection.value;
    if (!s.editable.value || !sel) return;
    const epoch = s.sheetEpoch, revision = s.cellRevision.value;
    if (!await copyToClipboard() || !s.editable.value || s.sheetEpoch !== epoch || s.cellRevision.value !== revision) return;
    us.saveUndo();
    s.clearCellsInRange(sel.startCol, sel.endCol, sel.startRow, sel.endRow);
    s.scheduleRender?.();
  }

  function clearSelected() {
    if (!s.editable.value) return;
    if (s.selection.value) {
      const sel = s.selection.value;
      s.clearCellsInRange(sel.startCol, sel.endCol, sel.startRow, sel.endRow);
      s.scheduleRender?.();
    }
  }

  // ============ 求和 ============
  function sumSelected() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel) return;
    us.saveUndo();
    const sc = sel.startCol, sr = sel.startRow, ec = sel.endCol, er = sel.endRow;
    if (sr === er) {
      if (ec + 1 < s.colCount) {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec)}${sr + 1}`;
        s.setCellValue(ec + 1, sr, `=SUM(${rangeRef})`);
      } else {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec - 1)}${sr + 1}`;
        s.setCellValue(ec, sr, `=SUM(${rangeRef})`);
      }
    } else {
      for (let c = sc; c <= ec; c++) {
        if (er + 1 < s.rowCount) {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er + 1}`;
          s.setCellValue(c, er + 1, `=SUM(${rangeRef})`);
        } else {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er}`;
          s.setCellValue(c, er, `=SUM(${rangeRef})`);
        }
      }
    }
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  // ============ 平均值 ============
  function avgSelected() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel) return;
    us.saveUndo();
    const sc = sel.startCol, sr = sel.startRow, ec = sel.endCol, er = sel.endRow;
    if (sr === er) {
      if (ec + 1 < s.colCount) {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec)}${sr + 1}`;
        s.setCellValue(ec + 1, sr, `=AVERAGE(${rangeRef})`);
      } else {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec - 1)}${sr + 1}`;
        s.setCellValue(ec, sr, `=AVERAGE(${rangeRef})`);
      }
    } else {
      for (let c = sc; c <= ec; c++) {
        if (er + 1 < s.rowCount) {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er + 1}`;
          s.setCellValue(c, er + 1, `=AVERAGE(${rangeRef})`);
        } else {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er}`;
          s.setCellValue(c, er, `=AVERAGE(${rangeRef})`);
        }
      }
    }
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  // ============ 计数 ============
  function countSelected() {
    if (!s.editable.value) return;
    const sel = s.selection.value;
    if (!sel) return;
    us.saveUndo();
    const sc = sel.startCol, sr = sel.startRow, ec = sel.endCol, er = sel.endRow;
    if (sr === er) {
      if (ec + 1 < s.colCount) {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec)}${sr + 1}`;
        s.setCellValue(ec + 1, sr, `=COUNT(${rangeRef})`);
      } else {
        const rangeRef = `${colToLabel(sc)}${sr + 1}:${colToLabel(ec - 1)}${sr + 1}`;
        s.setCellValue(ec, sr, `=COUNT(${rangeRef})`);
      }
    } else {
      for (let c = sc; c <= ec; c++) {
        if (er + 1 < s.rowCount) {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er + 1}`;
          s.setCellValue(c, er + 1, `=COUNT(${rangeRef})`);
        } else {
          const rangeRef = `${colToLabel(c)}${sr + 1}:${colToLabel(c)}${er}`;
          s.setCellValue(c, er, `=COUNT(${rangeRef})`);
        }
      }
    }
    s.scheduleRender?.();
    s.emitModelData?.();
  }

  // ============ 计算下拉框 ============
  const calcMenuOpen = ref(false);
  function onCalcMenuToggle(v: boolean) {
    calcMenuOpen.value = v;
    if (v) {
      us.textColorMenuOpen.value = false;
      us.fillColorMenuOpen.value = false;
      borderMenuOpen.value = false;
      us.fontSizeMenuOpen.value = false;
      mergeMenuOpen.value = false;
    }
  }
  function onCalcSum() {
    sumSelected();
    calcMenuOpen.value = false;
  }
  function onCalcAvg() {
    avgSelected();
    calcMenuOpen.value = false;
  }
  function onCalcCount() {
    countSelected();
    calcMenuOpen.value = false;
  }

  return {
    cachedBorder,
    cachedBorderColor,
    cachedBorderLineStyle,
    selBorderColor,
    selBorderLineStyle,
    borderMenuOpen,
    onBorderChange,
    onBorderColorChange,
    onBorderLineStyleChange,
    setCellBorderSide: setCellBorderSideNew,
    applyBorderToCell,
    applyCachedBorder,
    cellBorderWidth,

    mergeMenuOpen,
    onMergeMenuToggle,
    removeOverlappingMerges,
    mergeAndCenter,
    mergeAcross,
    mergeCells,
    unmergeCells,
    onApplyMerge,
    onMergeChange,

    copySourceRange: null as SelectionRange | null,
    copySourceStyles: [] as number[][],
    captureStyles,
    captureDataValidations,
    setCellWithStyle,
    copyToClipboard,
    copyRowCol: copyToClipboard,
    pasteFromClipboard,
    cutSelected,
    clearSelected,

    sumSelected,
    avgSelected,
    countSelected,

    calcMenuOpen,
    onCalcMenuToggle,
    onCalcSum,
    onCalcAvg,
    onCalcCount,
  };
}
