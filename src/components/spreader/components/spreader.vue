<script setup lang="ts">
import { ref, reactive, computed, watch, nextTick, provide, type Ref, type UnwrapRef } from 'vue';
import { SB_SIZE, DEFAULT_NOTE_AUTHOR, t } from '../core/constants';
import Toolbar from './toolbar.vue';
import Tabbar from './tabbar.vue';
import FindReplaceBar from './find-replace-bar.vue';
import NumberFormatDialog from './pickers/number-format-dialog.vue';
import SortConfirmDialog from './pickers/sort-confirm-dialog.vue';
import InsertFunctionDialog from './pickers/insert-function-dialog.vue';
import FilterPopup from './pickers/filter-popup.vue';
import ConditionalFormatManager from './pickers/conditional-format-manager.vue';
import ConditionalFormatRuleEditor from './pickers/conditional-format-rule-editor.vue';
import DataValidationDialog from './pickers/data-validation-dialog.vue';
import DataValidationDropdown from './pickers/data-validation-dropdown.vue';
import DataValidationAlert from './pickers/data-validation-alert.vue';
import DataValidationInputMessage from './pickers/data-validation-input-message.vue';
import NoteOverlay from './note-overlay.vue';
import type {
  SheetModelData,
  RuntimeSheetState,
  ConditionalFormattingRule,
  ConditionalFormattingCondition,
  CellIsOperator,
  DataValidationRule,
  DataValidationSeverity,
} from '../core/types';
import { createCoreState, type DataValidationAlertAction, type CoreState } from '../composables/core-state';
import { colToLabel } from '../core/utils';

import { createUndoStyles, bindMenuRefs, type UndoStylesState } from '../composables/undo-styles';
import { createBordersMerge, type BordersMergeState } from '../composables/borders-merge';
import { createSheetsOps, type SheetsOpsState } from '../composables/sheets-ops';
import { createInteractions, type InteractionsState } from '../composables/interactions';
import { createFindReplace, type FindReplaceState } from '../composables/find-replace';
import { NF_MIXED, NF_CUSTOM } from '../core/number-format';

// ============ Props ============
const props = withDefaults(defineProps<{
  rowCount?: number;
  colCount?: number;
  width?: number | string;
  height?: number | string;
  theme?: 'light' | 'dark';
  locale?: string;
  noteAuthor?: string;
  /** 只读模式：false 时禁止所有数据/格式修改（编辑、粘贴、剪切、删除、填充、行列增删与调整、格式、排序、筛选、CF、DV、批注、分组结构、工作表增删等），但保留选中、滚动、冻结、复制、查看等能力。默认 true（可编辑）。 */
  editable?: boolean;
}>(), {
  rowCount: 200,
  colCount: 26,
  theme: 'light',
  locale: 'zh-CN',
  noteAuthor: DEFAULT_NOTE_AUTHOR,
  editable: true,
});

// ============ v-model:data ============
const modelData = defineModel<SheetModelData[]>('data', { default: () => [] });

// ============ 创建各模块实例 ============
const coreStateRaw = createCoreState(
  props,
  { rowCount: props.rowCount, colCount: props.colCount, theme: props.theme, locale: props.locale },
);

// 先创建带正确类型的 sheetsCtx 占位
const sheetsCtx: {
  sheets: Ref<RuntimeSheetState[]>;
  activeSheetIndex: Ref<number>;
  saveSheet: () => void;
  loadSheet: (i: number) => void;
  mkSheet: (name: string, dims?: { colCount?: number; rowCount?: number }) => RuntimeSheetState;
} = {
  sheets: ref<RuntimeSheetState[]>([]),
  activeSheetIndex: ref(0),
  saveSheet: () => {},
  loadSheet: (_i: number) => {},
  mkSheet: (name: string) => ({
    id: '',
    name,
    cells: {},
    merges: {},
    styles: [{}],
    borders: [{}],
    selection: null,
    activeCell: { col: 0, row: 0 },
    scrollX: 0,
    scrollY: 0,
    colWidths: {},
    rowHeights: {},
    colCount: 0,
    rowCount: 0,
    freeze: { rows: 0, cols: 0 },
    filter: null,
    conditionalFormats: [],
    dataValidations: [],
    rowOutlines: [],
    columnOutlines: [],
    notes: {},
  }),
};

const undoStylesRaw = createUndoStyles(coreStateRaw, sheetsCtx);
const bordersMergeRaw = createBordersMerge(coreStateRaw, undoStylesRaw);

// 绑定边框/合并菜单引用到 undo-styles（用于互斥开关）
bindMenuRefs(undoStylesRaw, {
  borderMenuOpen: bordersMergeRaw.borderMenuOpen,
  mergeMenuOpen: bordersMergeRaw.mergeMenuOpen,
});

const sheetsOpsRaw = createSheetsOps(
  coreStateRaw,
  undoStylesRaw,
  modelData,
);

// 将 sheetsCtx 的实际引用替换为 sheetsOps 的
sheetsCtx.sheets = sheetsOpsRaw.sheets;
sheetsCtx.activeSheetIndex = sheetsOpsRaw.activeSheetIndex;
sheetsCtx.saveSheet = sheetsOpsRaw.saveSheet;
sheetsCtx.loadSheet = sheetsOpsRaw.loadSheet;
sheetsCtx.mkSheet = sheetsOpsRaw.mkSheet;

// 主题作用域：将当前主题通过 provide 下发给所有 Teleport 浮层，使 dark 状态仅作用于
// 本组件子树，而不在 <html> 上挂全局 .dark 类，避免污染父级项目的主题。
const spTheme = computed(() => props.theme);
provide('sp-theme', spTheme);

const interactionsRaw = createInteractions(
  coreStateRaw,
  undoStylesRaw,
  bordersMergeRaw,
  sheetsOpsRaw,
  () => {
    closeEditOverlays();
    findReplaceRaw.close();
  },
);

// 生命周期 / watch 装配
interactionsRaw.setupLifecycle();

// ============ 查找和替换 ============
const findReplaceRaw = createFindReplace(
  coreStateRaw,
  undoStylesRaw,
  sheetsOpsRaw,
);


// ============ reactive 包装：模板自动解包 ref/computed ============
const coreState = reactive(coreStateRaw) as unknown as UnwrapRef<CoreState>;
// 只读模式：将 props.editable 同步进 coreState（所有模块闭包共享同一 editable ref，运行时切换立即可用）
watch(
  () => props.editable,
  (v) => { coreStateRaw.editable.value = v ?? true; },
  { immediate: true },
);
// 只读生效时关闭所有已打开的编辑浮层/对话框：仅禁打开入口不够，
// 否则「浮层开着中途切只读」其确认/插入等按钮仍可点（底层 mutation 虽已拦截，但体验是点了没反应）。
function closeEditOverlays() {
  cfManagerOpen.value = false;
  cfEditorOpen.value = false;
  dvDialogOpen.value = false;
  insertFuncOpen.value = false;
  undoStylesRaw.nfDialogOpen.value = false;
  sheetsOpsRaw.sortConfirmOpen.value = false;
  if (dvAlert.value) onDvAlertResolve('cancel');
  if (interactionsRaw.noteUi.value?.mode === 'edit') interactionsRaw.closeNote();
  interactionsRaw.ctxMenu.value = null;
  interactionsRaw.closeFilterPopup();
  interactionsRaw.closeValidationDropdown();
}
watch(
  () => props.editable,
  (v) => { if (v === false) closeEditOverlays(); },
);
const undoStyles = reactive(undoStylesRaw) as unknown as UnwrapRef<UndoStylesState>;
const bordersMerge = reactive(bordersMergeRaw) as unknown as UnwrapRef<BordersMergeState>;
const sheetsOps = reactive(sheetsOpsRaw) as unknown as UnwrapRef<SheetsOpsState>;
// 直接用 sheetsOpsRaw 的顶层 ref 暴露给模板，避免 reactive 嵌套属性在 prop 传递时丢失响应式追踪
const sheets = sheetsOpsRaw.sheets;
const activeSheetIndex = sheetsOpsRaw.activeSheetIndex;
const sortMenuOpen = sheetsOpsRaw.sortMenuOpen;
const cachedSortOrder = sheetsOpsRaw.cachedSortOrder;
const outlineMenuOpen = ref(false);
// 条件格式 / 冻结窗格下拉的展开状态：接入 toolbar 的 coordToolbarMenu 协调器，
// 实现「同一时刻仅一个工具栏下拉打开」（与主栏 picker 同源）
const cfMenuOpen = ref(false);
const freezeMenuOpen = ref(false);
// 字体族 / 水平对齐 / 垂直对齐 / 数字格式下拉的展开状态：同样接入 toolbar 的 coordToolbarMenu 协调器
const fontMenuOpen = ref(false);
const hAlignMenuOpen = ref(false);
const vAlignMenuOpen = ref(false);
const numFmtMenuOpen = ref(false);
// 选区是否覆盖整行/整列：决定工具栏「分组」按钮是否可用（仅选中行/列才点亮），并作为菜单项作用轴（对标右键菜单按轴分菜单的逻辑，按钮版由选区定轴）
const outlineAxis = computed<'rows' | 'cols' | null>(() => {
  const sel = coreState.selection;
  if (!sel) return null;
  if (sel.startCol === 0 && sel.endCol === coreState.colCount - 1) return 'rows';
  if (sel.startRow === 0 && sel.endRow === coreState.rowCount - 1) return 'cols';
  return null;
});
const interactions = reactive(interactionsRaw) as unknown as UnwrapRef<InteractionsState>;
const findReplace = reactive(findReplaceRaw) as unknown as UnwrapRef<FindReplaceState>;

// 当前选区是否为单个单元格（计算下拉框的求和/平均值在单格时禁用，与右键菜单一致）
const isSingleCell = computed(() => {
  const sel = coreState.selection;
  return !!sel && sel.startCol === sel.endCol && sel.startRow === sel.endRow;
});

// 排序可用条件：与列右键菜单「排序」子项一致（合并单元格/公式阻断、需有可排数据）
const canSort = computed(() => {
  const sel = coreState.selection;
  if (!sel) return false;
  return sheetsOpsRaw.canSortColumns(sel.startCol, sel.endCol);
});

// 筛选可用条件：已存在筛选态（按钮选中态）时始终可用（点击即清除整个筛选）；
// 否则若选区命中任何跨多格合并单元格则禁用：合并单元格会破坏表头/数据探测，不应进入筛选态。
const canFilter = computed(() => {
  if (coreState.getFilter() !== null) return true;
  const sel = coreState.selection;
  if (!sel) return true;
  const sc = Math.min(sel.startCol, sel.endCol);
  const ec = Math.max(sel.startCol, sel.endCol);
  const sr = Math.min(sel.startRow, sel.endRow);
  const er = Math.max(sel.startRow, sel.endRow);
  for (const key in coreState.merges) {
    const m = coreState.merges[key]!;
    if (m.startCol === m.endCol && m.startRow === m.endRow) continue; // 单格不算合并
    if (sc <= m.endCol && ec >= m.startCol && sr <= m.endRow && er >= m.startRow) return false;
  }
  return true;
});

// 数字格式对话框初始格式：选区一致时用该格式；混合或自定义标记（NF_CUSTOM）时回退到活动单元格的真实格式代码，再不行则常规
const nfDialogCurrentFormat = computed(() => {
  const sel = undoStyles.selNumberFormat;
  if (sel !== NF_MIXED && sel !== NF_CUSTOM) return sel;
  const ac = coreState.activeCell;
  const st = coreStateRaw.resolveStyle(coreState.cells[coreState.cellKey(ac.col, ac.row)]);
  return typeof st?.numberFormat === 'string' ? st.numberFormat : '';
});

function setNfDialogOpen(v: boolean) {
  undoStylesRaw.nfDialogOpen.value = v;
}

// ============ 插入函数对话框 ============
const insertFuncOpen = ref(false);
function openInsertFunctionDialog() {
  insertFuncOpen.value = true;
}
function setInsertFuncOpen(v: boolean) {
  insertFuncOpen.value = v;
}
function onInsertFunction(text: string) {
  interactionsRaw.insertFunctionIntoCell(text);
}

// ============ 筛选开关（工具栏「筛选」按钮 / Ctrl+Shift+L） ============
// 切换整个 Sheet 的 AutoFilter：未启用时自动检测筛选范围（选区优先 → active cell 当前区域）→ 创建；
// 已启用时整体移除（恢复隐藏行、清除所有条件、移除表头箭头）。
function onToggleFilter() {
  if (coreStateRaw.editable.value === false) return;
  coreState.toggleAutoFilter();
  interactions.scheduleRender();
}

// 当前筛选列 Header 单元格显示值（用于弹窗标题）；空则回退列字母
function filterHeaderLabel(col: number): string {
  const f = coreState.getFilter();
  if (!f) return '';
  return coreState.getCellValue(col, f.range.startRow);
}

// ============ 冻结窗格工具栏事件 ============
// 冻结点是否位于 A1（选区左上角或活动单元格为 (0,0) 时无上方/左侧可冻结）
const freezePanesDisabled = computed(() => {
  const sel = coreState.selection;
  const r = sel ? sel.startRow : coreState.activeCell.row;
  const c = sel ? sel.startCol : coreState.activeCell.col;
  return r === 0 && c === 0;
});

function onFreezeChange(v: string) {
  if (coreStateRaw.editable.value === false) return;
  const cur = coreState.freeze;
  if (v === 'panes') {
    // 以选区/活动单元格的左上角作为冻结点（0-based：D5 -> { rows: 4, cols: 3 }）
    const sel = coreState.selection;
    const r = sel ? sel.startRow : coreState.activeCell.row;
    const c = sel ? sel.startCol : coreState.activeCell.col;
    coreState.setFreeze(r, c);
  } else if (v === 'firstRow') {
    coreState.setFreeze(1, cur.cols);
  } else if (v === 'firstCol') {
    coreState.setFreeze(cur.rows, 1);
  } else if (v === 'unfreeze') {
    coreState.clearFreeze();
  }
  interactions.scheduleRender();
}

// ============ 条件格式（Conditional Formatting）============
const toolbarRef = ref<InstanceType<typeof Toolbar> | null>(null);
const cfManagerOpen = ref(false);
const cfEditorOpen = ref(false);
const cfEditorRule = ref<ConditionalFormattingRule | null>(null);
const cfEditorMode = ref<'create' | 'edit'>('create');

// 新建规则的默认「应用于」范围：优先选区，否则活动单元格
const cfDefaultRangeText = computed(() => {
  const sel = coreState.selection;
  if (sel) {
    const a = colToLabel(sel.startCol) + (sel.startRow + 1);
    const b = colToLabel(sel.endCol) + (sel.endRow + 1);
    if (sel.startCol === sel.endCol && sel.startRow === sel.endRow) return a;
    return `${a}:${b}`;
  }
  const ac = coreState.activeCell;
  return colToLabel(ac.col) + (ac.row + 1);
});

function onCfPreset(type: string) {
  let condition: ConditionalFormattingCondition;
  const cellOps = ['equal', 'notEqual', 'greaterThan', 'greaterThanOrEqual', 'lessThan', 'lessThanOrEqual', 'between', 'notBetween'];
  if (cellOps.includes(type)) {
    condition = { type: 'cellIs', operator: type as CellIsOperator, value: '' };
  } else if (type === 'textContains') {
    condition = { type: 'textContains', value: '' };
  } else if (type === 'textNotContains') {
    condition = { type: 'textNotContains', value: '' };
  } else if (type === 'blank') {
    condition = { type: 'blank' };
  } else if (type === 'notBlank') {
    condition = { type: 'notBlank' };
  } else if (type === 'duplicate') {
    condition = { type: 'duplicate' };
  } else if (type === 'unique') {
    condition = { type: 'unique' };
  } else {
    condition = { type: 'cellIs', operator: 'greaterThan', value: '' };
  }
  cfEditorRule.value = {
    id: '',
    condition,
    format: { backgroundColor: '#DEEBF7', color: '#17375E' },
    ranges: [],
    priority: 0,
    stopIfTrue: false,
    enabled: true,
  };
  cfEditorMode.value = 'create';
  toolbarRef.value?.closeOverflow();
  cfEditorOpen.value = true;
}

function onCfNew() {
  cfEditorRule.value = {
    id: '',
    condition: { type: 'cellIs', operator: 'greaterThan', value: '' },
    format: { backgroundColor: '#DEEBF7', color: '#17375E' },
    ranges: [],
    priority: 0,
    stopIfTrue: false,
    enabled: true,
  };
  cfEditorMode.value = 'create';
  toolbarRef.value?.closeOverflow();
  cfEditorOpen.value = true;
}

function onCfManage() {
  toolbarRef.value?.closeOverflow();
  cfManagerOpen.value = true;
}

function onCfClear(scope: 'selection' | 'sheet') {
  if (coreStateRaw.editable.value === false) return;
  coreState.clearConditionalFormats(scope);
  interactions.scheduleRender();
}

function onCfSave(rule: ConditionalFormattingRule) {
  if (coreStateRaw.editable.value === false) return;
  if (rule.id) {
    coreState.updateConditionalFormatRule(rule.id, rule);
  } else {
    coreState.addConditionalFormatRule(rule);
  }
  cfEditorOpen.value = false;
}

function onCfEdit(rule: ConditionalFormattingRule) {
  cfEditorRule.value = rule;
  cfEditorMode.value = 'edit';
  toolbarRef.value?.closeOverflow();
  cfEditorOpen.value = true;
}

function onCfDelete(id: string) {
  if (coreStateRaw.editable.value === false) return;
  coreState.removeConditionalFormatRule(id);
}

function onCfMove(id: string, dir: 'up' | 'down') {
  if (coreStateRaw.editable.value === false) return;
  coreState.moveConditionalFormatRule(id, dir);
}

function onCfToggle(id: string, enabled: boolean) {
  if (coreStateRaw.editable.value === false) return;
  coreState.updateConditionalFormatRule(id, { enabled });
}

// ============ 数据验证（Data Validation）============
const dvDialogOpen = ref(false);
const dvDialogRule = ref<DataValidationRule | null>(null);
const dvDialogMode = ref<'create' | 'edit'>('create');

/** 打开对话框时的默认「应用于」：优先选区，否则活动单元格 */
const dvDefaultRangeText = computed(() => {
  const sel = coreState.selection;
  if (sel) {
    const a = colToLabel(sel.startCol) + (sel.startRow + 1);
    const b = colToLabel(sel.endCol) + (sel.endRow + 1);
    if (sel.startCol === sel.endCol && sel.startRow === sel.endRow) return a;
    return `${a}:${b}`;
  }
  const ac = coreState.activeCell;
  return colToLabel(ac.col) + (ac.row + 1);
});

/** 出错警告弹窗：Promise 化，便于 core-state 的输入链路 await 用户决策 */
const dvAlert = ref<{
  severity: DataValidationSeverity;
  title: string;
  message: string;
  col: number;
  row: number;
} | null>(null);
let dvAlertResolve: ((v: DataValidationAlertAction) => void) | null = null;

/** 由 core-state 注入：弹出出错警告并等待用户决策 */
function showValidationAlert(payload: {
  severity: DataValidationSeverity;
  title: string;
  message: string;
  col: number;
  row: number;
}): Promise<DataValidationAlertAction> {
  return new Promise((resolve) => {
    dvAlertResolve = resolve;
    dvAlert.value = { ...payload };
  });
}
coreStateRaw.showValidationAlert = showValidationAlert;

/** 分组校验提示（应用内对话框，与数据验证警告同一套视觉组件，替代 window.alert） */
const outlineAlert = ref<string | null>(null);
function showOutlineAlert(message: string) {
  outlineAlert.value = message;
}
function onOutlineAlertResolve() {
  outlineAlert.value = null;
}
interactionsRaw.showOutlineAlert = showOutlineAlert;

/** list 跨表引用：按 id 或名称定位工作表的 cells（当前表直接返回运行时 cells，保证读到最新值） */
coreStateRaw.getSheetCellsById = (sheetId: string) => {
  const idx = sheetsOpsRaw.sheets.value.findIndex((x) => x.id === sheetId || x.name === sheetId);
  if (idx < 0) return null;
  if (idx === sheetsOpsRaw.activeSheetIndex.value) return coreStateRaw.cells;
  return sheetsOpsRaw.sheets.value[idx]!.cells;
};

/** 右键菜单 / 工具栏入口：打开数据验证对话框 */
coreStateRaw.requestDataValidationDialog = () => openDataValidationDialog();

function openDataValidationDialog() {
  // 已有规则：按活动单元格命中加载，用户修改后更新原 Rule（不重复创建）
  const ac = coreState.activeCell;
  const existing = coreStateRaw.getDataValidationRule(ac.row, ac.col);
  dvDialogRule.value = existing ? JSON.parse(JSON.stringify(existing)) as DataValidationRule : null;
  dvDialogMode.value = existing ? 'edit' : 'create';
  toolbarRef.value?.closeOverflow();
  dvDialogOpen.value = true;
}

function onDvSave(rule: DataValidationRule) {
  if (coreStateRaw.editable.value === false) return;
  // 「任何值」：按对话框中填写的范围清除数据验证（与 Excel 一致），不创建/更新规则
  if (rule.type === 'any') {
    rule.ranges.forEach((r) => coreStateRaw.clearDataValidation(r));
    dvDialogOpen.value = false;
    interactionsRaw.scheduleRender();
    return;
  }
  if (rule.id) {
    coreStateRaw.updateDataValidation(rule.id, rule);
  } else {
    coreStateRaw.createDataValidation(rule);
  }
  dvDialogOpen.value = false;
  interactionsRaw.scheduleRender();
}

function onDvClear() {
  if (coreStateRaw.editable.value === false) return;
  const sel = coreState.selection;
  if (sel) coreStateRaw.clearDataValidation(sel);
  dvDialogOpen.value = false;
  interactionsRaw.scheduleRender();
}

function onDvAlertResolve(action: DataValidationAlertAction) {
  dvAlert.value = null;
  const resolve = dvAlertResolve;
  dvAlertResolve = null;
  // 编辑态被拦截：把焦点与选区交还给被编辑的单元格，便于用户直接修正
  nextTick(() => {
    const ec = coreState.editingCell;
    if (ec) {
      coreStateRaw.selectCell(ec.col, ec.row);
      coreStateRaw.ensureVisible(ec.col, ec.row);
      interactionsRaw.scheduleRender();
      sheetsOpsRaw.focusEditInput();
    }
  });
  resolve?.(action);
}

/** 输入信息提示：位置随活动单元格 / 滚动实时重算（复用 cellToScreenRect，兼容冻结与合并） */
const dvInputTip = computed(() => {
  const ac = coreState.activeCell;
  const msg = coreStateRaw.getValidationInputMessage(ac.row, ac.col);
  if (!msg) return null;
  const rect = coreStateRaw.cellToScreenRect(ac.row, ac.col);
  const wrapper = sheetsOpsRaw.wrapperRef.value;
  const offset = wrapper ? wrapper.getBoundingClientRect() : { left: 0, top: 0 };
  return {
    title: msg.title,
    message: msg.message,
    x: offset.left + rect.x,
    y: offset.top + rect.y,
    width: rect.width,
    height: rect.height,
  };
});

/** 单元格批注浮层：anchor 随活动 noteUi 单元格 / 滚动实时重算（复用 cellToScreenRect，兼容冻结与合并） */
const noteAnchor = computed(() => {
  const ui = interactionsRaw.noteUi.value;
  if (!ui) return null;
  const rect = coreStateRaw.cellToScreenRect(ui.row, ui.col);
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
});
/** 批注对象（view 模式读取；edit 模式预填）；新建时为 null */
const noteCurrent = computed(() => {
  const ui = interactionsRaw.noteUi.value;
  if (!ui) return null;
  return coreStateRaw.getNote(ui.row, ui.col) ?? null;
});
const notePlaceholder = computed(() => t(coreState.locale, 'notePlaceholder'));

// ============ 模板赋值辅助函数（用于 @update:xxx 事件）============
function setFontSizeMenuOpen(v: boolean) {
  undoStylesRaw.fontSizeMenuOpen.value = v;
}
function setTextColorMenuOpen(v: boolean) {
  undoStylesRaw.textColorMenuOpen.value = v;
}
function setFillColorMenuOpen(v: boolean) {
  undoStylesRaw.fillColorMenuOpen.value = v;
}
/** 工具栏「分组」菜单动作 → 交互层 分组/取消分组/展开折叠/清除（按行/列分轴，与行列右键菜单分组子菜单一致） */
function onOutlineAction(action: string) {
  switch (action) {
    case 'group-rows':
      interactionsRaw.outlineGroupRows();
      break;
    case 'group-cols':
      interactionsRaw.outlineGroupCols();
      break;
    case 'ungroup-rows':
      interactionsRaw.outlineUngroupRows();
      break;
    case 'ungroup-cols':
      interactionsRaw.outlineUngroupCols();
      break;
    case 'clear-rows':
      coreStateRaw.clearRowGroups();
      break;
    case 'clear-cols':
      coreStateRaw.clearColumnGroups();
      break;
    case 'expand-rows':
      interactionsRaw.outlineExpandRows();
      break;
    case 'expand-cols':
      interactionsRaw.outlineExpandCols();
      break;
    case 'collapse-rows':
      interactionsRaw.outlineCollapseRows();
      break;
    case 'collapse-cols':
      interactionsRaw.outlineCollapseCols();
      break;
  }
}
function setRenTabVal(v: string) {
  interactionsRaw.renTabVal.value = v;
}
function setCtxMenuNull() {
  interactionsRaw.ctxMenu.value = null;
}

// 函数 ref 绑定（用于嵌套在 reactive 对象中的 ref）
const setFormulaBarRef = (el: unknown) => {
  sheetsOpsRaw.formulaBarRef.value = el as HTMLTextAreaElement | null;
};
function toggleFormulaBarExpanded() {
  interactionsRaw.formulaBarExpanded.value = !interactionsRaw.formulaBarExpanded.value;
}
/** 表格容器元素（响应式副本）：传给 Toolbar 作为弹出菜单的边界基准，
 *  使其嵌入宿主 Vue 页面时菜单不会越界盖住宿主内容。 */
const wrapperEl = ref<HTMLDivElement | null>(null);
const setWrapperRef = (el: unknown) => {
  sheetsOpsRaw.wrapperRef.value = el as HTMLDivElement | null;
  wrapperEl.value = el as HTMLDivElement | null;
};
const setCanvasRef = (el: unknown) => {
  sheetsOpsRaw.canvasRef.value = el as HTMLCanvasElement | null;
};
const setFreezeCanvasRef = (el: unknown) => {
  sheetsOpsRaw.freezeCanvasRef.value = el as HTMLCanvasElement | null;
};
const setEditInputRef = (el: unknown) => {
  sheetsOpsRaw.editInputRef.value = el as HTMLTextAreaElement | null;
};
const setDimInputRef = (el: unknown) => {
  interactionsRaw.dimInputRef.value = el as HTMLInputElement | null;
};
const gridDescription = computed(() => {
  const { col, row } = coreStateRaw.activeCell.value;
  const address = colToLabel(col) + (row + 1);
  const locale = coreStateRaw.locale.value;
  const sel = coreStateRaw.selection.value;
  const range = sel && (sel.startCol !== sel.endCol || sel.startRow !== sel.endRow)
    ? colToLabel(sel.startCol) + (sel.startRow + 1) + '–' + colToLabel(sel.endCol) + (sel.endRow + 1) : '';
  const mode = !props.editable ? t(locale, 'gridReadOnly') : coreStateRaw.editingCell.value ? t(locale, 'gridEditing') : '';
  return [address, coreStateRaw.getCellValue(col, row) || t(locale, 'gridEmpty'), range, mode].filter(Boolean).join(', ');
});
</script>

<template>
  <div
    class="spreadsheet-outer"
    @keydown="findReplaceRaw.onShortcut"
    :class="{ dark: spTheme === 'dark' }"
    :style="sheetsOps.outerStyle"
  >
    <!-- 工具栏 -->
    <Toolbar
      ref="toolbarRef"
      :editable="props.editable"
      :locale="coreState.locale"
      :can-undo="undoStyles.canUndo"
      :can-redo="undoStyles.canRedo"
      :paint-fmt-active="undoStyles.paintFmt !== null"
      :has-selection="undoStyles.hasSelection"
      :font-family-options="undoStyles.fontFamilyOptions"
      :font-size-options="undoStyles.fontSizeOptions"
      :sel-font-family="undoStyles.selFontFamily"
      :sel-font-size="undoStyles.selFontSize"
      :font-size-input="undoStyles.fontSizeInput"
      :font-size-menu-open="undoStyles.fontSizeMenuOpen"
      :sel-font-weight="undoStyles.selFontWeight"
      :sel-font-style="undoStyles.selFontStyle"
      :sel-underline="undoStyles.selUnderline"
      :sel-strikethrough="undoStyles.selStrikethrough"
      :sel-text-color="undoStyles.selTextColor"
      :text-color-menu-open="undoStyles.textColorMenuOpen"
      :sel-fill-color="undoStyles.selFillColor"
      :fill-color-menu-open="undoStyles.fillColorMenuOpen"
      :cached-text-color="undoStyles.cachedTextColor"
      :cached-fill-color="undoStyles.cachedFillColor"
      :border-menu-open="bordersMerge.borderMenuOpen"
      :cached-border="bordersMerge.cachedBorder"
      :cached-border-color="bordersMerge.cachedBorderColor"
      :cached-border-line-style="bordersMerge.cachedBorderLineStyle"
      :sort-menu-open="sortMenuOpen"
      :cached-sort-order="cachedSortOrder"
      :can-sort="canSort"
      :outline-menu-open="outlineMenuOpen"
      :outline-axis="outlineAxis"
      :can-filter="canFilter"
      :filter-active="coreState.getFilter() !== null"
      :h-align-options="undoStyles.hAlignOptions"
      :v-align-options="undoStyles.vAlignOptions"
      :sel-h-align="undoStyles.selHAlign"
      :sel-v-align="undoStyles.selVAlign"
      :sel-wrap="undoStyles.selWrap"
      :merge-menu-open="bordersMerge.mergeMenuOpen"
      :calc-menu-open="bordersMerge.calcMenuOpen"
      :cf-menu-open="cfMenuOpen"
      :freeze-menu-open="freezeMenuOpen"
      :font-menu-open="fontMenuOpen"
      :h-align-menu-open="hAlignMenuOpen"
      :v-align-menu-open="vAlignMenuOpen"
      :num-fmt-menu-open="numFmtMenuOpen"
      :is-single-cell="isSingleCell"
      :has-freeze="coreState.freeze.rows > 0 || coreState.freeze.cols > 0"
      :freeze-panes-disabled="freezePanesDisabled"
      :sel-number-format="undoStyles.selNumberFormatDisplay"
      :nf-options="undoStyles.nfOptions"
      :can-increase-decimals="undoStyles.canIncreaseDecimals"
      :can-decrease-decimals="undoStyles.canDecreaseDecimals"
      :boundary-el="wrapperEl"
      @undo="undoStyles.undo()"
      @redo="undoStyles.redo()"
      @paint-format="undoStyles.onPaintFormat"
      @clear-format="undoStyles.clearFormat()"
      @number-format-change="undoStyles.onNumberFormatChange($event)"
      @increase-decimals="undoStyles.onIncreaseDecimals"
      @decrease-decimals="undoStyles.onDecreaseDecimals"
      @font-family-change="undoStyles.onFontFamilyChange($event)"
      @font-size-input="undoStyles.onFontSizeInput($event)"
      @font-size-blur="undoStyles.onFontSizeBlur"
      @font-size-keydown="undoStyles.onFontSizeKeydown($event)"
      @font-size-change="undoStyles.onFontSizeChange($event)"
      @update:font-size-menu-open="setFontSizeMenuOpen($event)"
      @font-size-toggle="undoStyles.toggleFontSizeMenu()"
      @font-size-step-up="undoStyles.onFontSizeStepUp"
      @font-size-step-down="undoStyles.onFontSizeStepDown"
      @bold-toggle="undoStyles.toggleFontWeight"
      @italic-toggle="undoStyles.toggleFontStyle"
      @underline-toggle="undoStyles.toggleUnderline"
      @strikethrough-toggle="undoStyles.toggleStrikethrough"
      @text-color-change="undoStyles.onTextColorChange($event)"
      @update:text-color-menu-open="setTextColorMenuOpen($event)"
      @fill-color-change="undoStyles.onFillColorChange($event)"
      @update:fill-color-menu-open="setFillColorMenuOpen($event)"
      @apply-text-color="undoStyles.applyCachedTextColor"
      @apply-fill-color="undoStyles.applyCachedFillColor"
      @update:border-menu-open="undoStyles.onBorderMenuToggle($event)"
      @border-change="bordersMerge.onBorderChange($event)"
      @border-color-change="bordersMerge.onBorderColorChange($event)"
      @border-line-style-change="bordersMerge.onBorderLineStyleChange($event)"
      @apply-border="bordersMerge.applyCachedBorder"
      @update:sort-menu-open="sheetsOps.onSortMenuToggle($event)"
      @sort-change="sheetsOps.onSortChange($event)"
      @apply-sort="sheetsOps.applyCachedSort"
      @update:outline-menu-open="outlineMenuOpen = $event"
      @outline-action="onOutlineAction($event)"
      @toggle-filter="onToggleFilter"
      @freeze-change="onFreezeChange($event)"
      @h-align-change="undoStyles.onHAlignChange($event)"
      @v-align-change="undoStyles.onVAlignChange($event)"
      @wrap-toggle="undoStyles.onWrapToggle"
      @update:merge-menu-open="bordersMerge.onMergeMenuToggle($event)"
      @merge-change="bordersMerge.onMergeChange($event)"
      @apply-merge="bordersMerge.onApplyMerge"
      @update:calc-menu-open="bordersMerge.onCalcMenuToggle($event)"
      @update:cf-menu-open="cfMenuOpen = $event"
      @update:freeze-menu-open="freezeMenuOpen = $event"
      @update:font-menu-open="fontMenuOpen = $event"
      @update:h-align-menu-open="hAlignMenuOpen = $event"
      @update:v-align-menu-open="vAlignMenuOpen = $event"
      @update:num-fmt-menu-open="numFmtMenuOpen = $event"
      @calc-sum="bordersMerge.onCalcSum"
      @calc-avg="bordersMerge.onCalcAvg"
      @calc-count="bordersMerge.onCalcCount"
      @find="findReplaceRaw.openFind()"
      @cf-preset="onCfPreset($event)"
      @cf-new-rule="onCfNew"
      @cf-manage="onCfManage"
      @cf-clear="onCfClear($event)"
      @open-data-validation="openDataValidationDialog"
    />

    <!-- 查找和替换栏 -->
    <FindReplaceBar
      :open="findReplace.open"
      :editable="props.editable"
      :find-text="findReplace.findText"
      :replace-text="findReplace.replaceText"
      :scope="findReplace.scope"
      :match-case="findReplace.matchCase"
      :match-entire-cell="findReplace.matchEntireCell"
      :current-index="findReplace.currentIndex"
      :total="findReplace.results.length"
      :message="findReplace.message"
      :focus-token="findReplace.focusToken"
      :locale="coreState.locale"
      @update:find-text="findReplaceRaw.findText.value = $event"
      @update:replace-text="findReplaceRaw.replaceText.value = $event"
      @update:scope="findReplaceRaw.scope.value = $event"
      @update:match-case="findReplaceRaw.matchCase.value = $event"
      @update:match-entire-cell="findReplaceRaw.matchEntireCell.value = $event"
      @prev="findReplaceRaw.findPrev()"
      @next="findReplaceRaw.findNext()"
      @replace="findReplaceRaw.replace()"
      @replace-all="findReplaceRaw.replaceAll()"
      @close="findReplaceRaw.close()"
    />

    <!-- 数字格式配置对话框 -->
    <NumberFormatDialog
      :model-open="undoStyles.nfDialogOpen"
      :editable="props.editable"
      :locale="coreState.locale"
      :current-format="nfDialogCurrentFormat"
      :is-custom="undoStyles.selNumberFormat === NF_CUSTOM"
      @update:model-open="setNfDialogOpen($event)"
      @apply="undoStyles.applyNumberFormatCode($event)"
    />

    <!-- 排序提醒对话框 -->
    <SortConfirmDialog
      :model-open="sheetsOps.sortConfirmOpen"
      :editable="props.editable"
      :locale="coreState.locale"
      @update:model-open="sheetsOps.sortConfirmOpen = $event"
      @confirm="sheetsOps.confirmSort($event)"
      @cancel="sheetsOps.cancelSortConfirmation()"
    />

    <!-- 插入函数对话框 -->
    <InsertFunctionDialog
      :model-open="insertFuncOpen"
      :editable="props.editable"
      :locale="coreState.locale"
      @update:model-open="setInsertFuncOpen($event)"
      @insert="onInsertFunction($event)"
    />

    <!-- 编辑栏 -->
    <div class="formula-bar">
      <div class="formula-bar__cell-label">
        {{ interactions.activeCellLabel }}
      </div>
      <div class="formula-bar__field" @focusout="interactions.onFormulaBarBlur">
        <button
          v-if="props.editable"
          type="button"
          class="formula-bar__btn formula-bar__btn--fx"
          :title="t(coreState.locale, 'insertFunctionTitle')"
          :aria-label="t(coreState.locale, 'insertFunctionTitle')"
          @mousedown.prevent
          @click.stop="openInsertFunctionDialog"
        >
          <svg
            class="formula-bar__fx-icon"
            width="16"
            height="16"
            viewBox="0 0 1024 1024"
            version="1.1"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <path
              fill="currentColor"
              d="M841 370c3-3.3 2.7-8.3-0.6-11.3-1.5-1.3-3.4-2.1-5.3-2.1h-72.6c-2.4 0-4.6 1-6.1 2.8L633.5 504.6c-2.9 3.4-7.9 3.8-11.3 0.9-0.9-0.8-1.6-1.7-2.1-2.8l-63.5-141.3c-1.3-2.9-4.1-4.7-7.3-4.7H380.7l0.9-4.7 8-42.3c10.5-55.4 38-81.4 85.8-81.4 18.6 0 35.5 1.7 48.8 4.7l14.1-66.8c-22.6-4.7-35.2-6.1-54.9-6.1-103.3 0-156.4 44.3-175.9 147.3l-9.4 49.4h-97.6c-3.8 0-7.1 2.7-7.8 6.4L181.9 415c-0.9 4.3 1.9 8.6 6.2 9.5 0.5 0.1 1.1 0.2 1.6 0.2H284l-89 429.9c-0.9 4.3 1.9 8.6 6.2 9.5 0.5 0.1 1.1 0.2 1.6 0.2H269c3.8 0 7.1-2.7 7.8-6.4l89.7-433.1h135.8l68.2 139.1c1.4 2.9 1 6.4-1.2 8.8l-180.6 203c-2.9 3.3-2.6 8.4 0.7 11.3 1.5 1.3 3.4 2 5.3 2h72.7c2.4 0 4.6-1 6.1-2.8l123.7-146.7c2.8-3.4 7.9-3.8 11.3-1 0.9 0.8 1.6 1.7 2.1 2.8L676.4 784c1.3 2.8 4.1 4.7 7.3 4.7h64.6c4.4 0 8-3.6 8-8 0-1.2-0.3-2.4-0.8-3.5l-95.2-198.9c-1.4-2.9-0.9-6.4 1.3-8.8L841 370z"
            />
          </svg>
        </button>
        <textarea
          :ref="setFormulaBarRef"
          class="formula-bar__input"
          :class="{ 'formula-bar__input--expanded': interactions.formulaBarExpanded }"
          :rows="interactions.formulaBarExpanded ? 3 : 1"
          :value="interactions.formulaBarDisplay"
          :aria-label="t(coreState.locale, 'formulaBarLabel')"
          :readonly="!props.editable"
          spellcheck="false"
          @focus="interactions.onFormulaBarFocus"
          @input="interactions.onFormulaBarInput"
          @keydown="interactions.onFormulaBarKeydown"
        />
        <div v-if="props.editable" class="formula-bar__buttons" :class="{ 'is-editing': coreState.editingCell }">
          <button
            type="button"
            class="formula-bar__btn formula-bar__btn--cancel"
            :title="t(coreState.locale, 'formulaBarCancel')"
            :aria-label="t(coreState.locale, 'cancel')"
            @mousedown.prevent
            @click.stop="interactions.cancelFormulaBarEdit"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden="true"
            >
              <path
                d="M3 3l8 8M11 3l-8 8"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
              />
            </svg>
          </button>
          <button
            type="button"
            class="formula-bar__btn formula-bar__btn--accept"
            :title="t(coreState.locale, 'formulaBarAccept')"
            :aria-label="t(coreState.locale, 'accept')"
            @mousedown.prevent
            @click.stop="interactions.acceptFormulaBarEdit"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              aria-hidden="true"
            >
              <path
                d="M2.5 7.5l3.5 3.5L12 3.5"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>
        <button
          type="button"
          class="formula-bar__toggle"
          :aria-expanded="interactions.formulaBarExpanded"
          :title="t(coreState.locale, interactions.formulaBarExpanded ? 'formulaBarCollapse' : 'formulaBarExpand')"
          @mousedown.prevent
          @click.stop="toggleFormulaBarExpanded"
        >
          <svg
            v-if="!interactions.formulaBarExpanded"
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          ><path
            d="M2 4l4 4 4-4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          /></svg>
          <svg
            v-else
            width="12"
            height="12"
            viewBox="0 0 12 12"
            aria-hidden="true"
          ><path
            d="M2 8l4-4 4 4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          /></svg>
        </button>
      </div>
    </div>

    <div class="spreadsheet-surface" :style="{ '--sp-rail-size': SB_SIZE + 'px' }">
      <div
        :ref="setWrapperRef"
        class="spreadsheet-wrapper"
        role="grid"
        :aria-label="t(coreState.locale, 'gridLabel')"
        :aria-readonly="!props.editable"
        :aria-rowcount="coreState.rowCount"
        :aria-colcount="coreState.colCount"
      >
        <div class="sp-sr-only" role="row" :aria-rowindex="coreState.activeCell.row + 1">
          <span role="gridcell" aria-selected="true" :aria-colindex="coreState.activeCell.col + 1" aria-live="polite">{{ gridDescription }}</span>
        </div>
        <canvas
          :aria-label="gridDescription"
          :ref="setCanvasRef"
          class="grid-canvas"
          tabindex="0"
          @mousedown="interactions.onMouseDown"
          @mousemove="interactions.onMouseMove"
          @mouseup="interactions.onMouseUp"
          @mouseleave="interactions.onMouseLeave"
          @dblclick="interactions.onDblClick"
          @paste="interactions.onEditPaste"
          @wheel.prevent="interactions.onWheel"
          @focus="sheetsOps.onCanvasFocus"
          @keydown="interactions.onKeydown"
          @contextmenu="interactions.onCanvasCtx"
          @touchstart.prevent="interactions.onTouchStart"
          @touchmove.prevent="interactions.onTouchMove"
          @touchend="interactions.onTouchEnd"
          @touchcancel="interactions.onTouchCancel"
        />
        <canvas
          :ref="setFreezeCanvasRef"
          class="grid-canvas grid-canvas--freeze"
          aria-hidden="true"
        />
        <textarea
          :ref="setEditInputRef"
          class="cell-editor"
          :aria-label="gridDescription"
          :readonly="!props.editable"
          :writingsuggestions="coreState.editingCell ? undefined : 'false'"
          :value="coreState.editValue"
          :style="interactions.editInputStyle"
          @input="interactions.onEditInput"
          @keydown="interactions.onEditKd"
          @compositionstart="interactions.onEditCompositionStart"
          @compositionend="interactions.onEditCompositionEnd"
          @blur="interactions.onEditBlur"
          @paste="interactions.onEditPaste"
        />
        <!-- 单元格批注浮层（view 查看已存批注 / edit 新建/编辑批注） -->
        <NoteOverlay
          v-if="interactions.noteUi && noteAnchor"
          :anchor="noteAnchor"
          :mode="interactions.noteUi.mode"
          :note="noteCurrent"
          :author="props.noteAuthor"
          :locale="coreState.locale"
          :placeholder="notePlaceholder"
          :boundary-el="wrapperEl"
          @save="(text: string) => interactionsRaw.saveNoteAt(interactions.noteUi!.row, interactions.noteUi!.col, text, props.noteAuthor)"
          @delete="interactionsRaw.removeNoteAt(interactions.noteUi!.row, interactions.noteUi!.col)"
          @close="interactionsRaw.closeNote()"
        />
      </div>
      <!-- 垂直滚动条 -->
      <div
        v-if="sheetsOps.maxScrollY > 0"
        class="v-scrollbar"
        :style="{ marginTop: interactions.vScrollbarTop + 'px' }"
      >
        <button
          class="sb-btn sb-btn--up" :aria-label="t(coreState.locale, 'scrollUp')"
          @mousedown.prevent="sheetsOps.clampScroll(null, coreState.scrollY - 50); interactions.scheduleRender()"
        >
          <span class="sb-arrow sb-arrow--up" />
        </button>
        <div
          class="sb-track sb-track--v"
          @mousedown="interactions.onVTrk"
        >
          <div
            class="sb-thumb sb-thumb--v"
            :style="{ top: interactions.vThumbT + 'px', height: interactions.vThumbH + 'px' }"
            @mousedown="interactions.onVStart"
          />
        </div>
        <button
          class="sb-btn sb-btn--down" :aria-label="t(coreState.locale, 'scrollDown')"
          @mousedown.prevent="sheetsOps.clampScroll(null, coreState.scrollY + 50); interactions.scheduleRender()"
        >
          <span class="sb-arrow sb-arrow--down" />
        </button>
      </div>
      <!-- 水平滚动条 -->
      <div
        v-if="sheetsOps.maxScrollX > 0"
        class="h-scrollbar"
        :style="{ marginLeft: interactions.hScrollbarLeft + 'px' }"
      >
        <button
          class="sb-btn sb-btn--left" :aria-label="t(coreState.locale, 'scrollLeft')"
          @mousedown.prevent="sheetsOps.clampScroll(coreState.scrollX - 50, null); interactions.scheduleRender()"
        >
          <span class="sb-arrow sb-arrow--left" />
        </button>
        <div
          class="sb-track sb-track--h"
          @mousedown="interactions.onHTrk"
        >
          <div
            class="sb-thumb sb-thumb--h"
            :style="{ left: interactions.hThumbL + 'px', width: interactions.hThumbW + 'px' }"
            @mousedown="interactions.onHStart"
          />
        </div>
        <button
          class="sb-btn sb-btn--right" :aria-label="t(coreState.locale, 'scrollRight')"
          @mousedown.prevent="sheetsOps.clampScroll(coreState.scrollX + 50, null); interactions.scheduleRender()"
        >
          <span class="sb-arrow sb-arrow--right" />
        </button>
      </div>
      <div
        v-if="sheetsOps.maxScrollX > 0 && sheetsOps.maxScrollY > 0"
        class="sb-corner"
      />
    </div>

    <!-- Sheet 标签栏 -->
    <Tabbar
      :locale="coreState.locale"
      :sheets="sheets"
      :active-sheet-index="activeSheetIndex"
      :ren-tab="interactions.renTab"
      :ren-tab-val="interactions.renTabVal"
      :boundary-el="wrapperEl"
      :editable="props.editable"
      @tab-click="interactions.onTabClick($event)"
      @tab-dblclick="interactions.onTabDblClick($event)"
      @tab-contextmenu="interactions.onTabCtxMenu($event.ev, $event.i)"
      @tab-rename-input="setRenTabVal($event)"
      @tab-rename-keydown="interactions.onTabRenameKd($event)"
      @tab-rename-commit="interactions.commitTabRename"
      @tabbar-contextmenu="interactions.onTabBarCtx($event)"
      @delete-sheet="
        sheetsOps.removeSheet($event);
        interactions.scheduleRender();
      "
      @add-sheet="
        sheetsOps.addSheet();
        interactions.scheduleRender();
      "
    />

    <!-- 右键菜单 -->
    <Teleport to="body">
      <Transition name="menu-pop">
        <div
          v-if="interactions.ctxMenu"
          class="context-menu sp-spreader-overlay"
          :class="{ dark: spTheme === 'dark' }"
          :style="{ left: interactions.ctxMenu.x + 'px', top: interactions.ctxMenu.y + 'px' }"
          @click.stop
        >
          <template
            v-for="(item, i) in interactions.ctxMenu.items"
            :key="i"
          >
            <div
              class="context-menu__item"
              :class="{ 'context-menu__item--disabled': item.disabled }"
              @click="!item.disabled && item.action && (item.action(), setCtxMenuNull())"
              @mouseenter="interactions.onCtxItemEnter($event, item)"
            >
              <span class="context-menu__label">{{ item.label }}</span>
              <svg
                v-if="item.children"
                class="context-menu__arrow"
                viewBox="0 0 1024 1024"
                version="1.1"
                xmlns="http://www.w3.org/2000/svg"
                p-id="22869"
              >
                <path
                  d="M361.386667 180.053333a32 32 0 0 0 0 45.226667L648.106667 512l-286.72 286.72a32 32 0 1 0 45.226666 45.226667l309.333334-309.333334a32 32 0 0 0 0-45.226666L406.613333 180.053333a32 32 0 0 0-45.226666 0z"
                  p-id="22870"
                />
              </svg>
              <div
                v-if="item.children"
                class="context-submenu"
                :class="{ 'context-submenu--left': interactions.ctxSubmenuLeft }"
              >
                <div
                  v-for="(child, j) in item.children"
                  :key="j"
                  class="context-menu__item"
                  :class="{ 'context-menu__item--disabled': child.disabled }"
                  @click.stop="!child.disabled && child.action && (child.action(), setCtxMenuNull())"
                >
                  {{ child.label }}
                </div>
              </div>
            </div>
          </template>
        </div>
      </Transition>
    </Teleport>

    <!-- 筛选弹窗 -->
    <FilterPopup
      v-if="interactions.filterPopup"
      :key="interactions.filterPopup.col"
      :col="interactions.filterPopup.col"
      :header-label="filterHeaderLabel(interactions.filterPopup.col)"
      :anchor="{ x: interactions.filterPopup.x, y: interactions.filterPopup.y }"
      :locale="coreState.locale"
      :get-filter="coreState.getFilter"
      :set-filter="coreState.setFilter"
      :set-filter-column="coreState.setFilterColumn"
      :clear-filter-column="coreState.clearFilterColumn"
      :get-column-candidates="coreState.getColumnCandidates"
      :close="interactions.closeFilterPopup"
      :boundary-el="wrapperEl"
    />

    <!-- 条件格式管理器 -->
    <Teleport to="body">
      <div
        v-if="cfManagerOpen"
        class="cf-modal-mask sp-spreader-overlay"
        :class="{ dark: spTheme === 'dark' }"
        @click.self="cfManagerOpen = false"
      >
        <ConditionalFormatManager
          :locale="coreState.locale"
          :editable="props.editable"
          :rules="coreState.conditionalFormats"
          @new="onCfNew"
          @edit="onCfEdit"
          @delete="onCfDelete"
          @move="onCfMove"
          @toggle="onCfToggle"
          @close="cfManagerOpen = false"
        />
      </div>
    </Teleport>

    <!-- 条件格式规则编辑器 -->
    <Teleport to="body">
      <div
        v-if="cfEditorOpen"
        class="cf-modal-mask sp-spreader-overlay"
        :class="{ dark: spTheme === 'dark' }"
        @click.self="cfEditorOpen = false"
      >
        <ConditionalFormatRuleEditor
          :locale="coreState.locale"
          :editable="props.editable"
          :mode="cfEditorMode"
          :rule="cfEditorRule"
          :default-range-text="cfDefaultRangeText"
          @save="onCfSave"
          @cancel="cfEditorOpen = false"
        />
      </div>
    </Teleport>

    <!-- 数据验证下拉列表（List Validation） -->
    <DataValidationDropdown
      v-if="interactions.validationDropdown"
      :key="`${interactions.validationDropdown.col},${interactions.validationDropdown.row}`"
      :items="interactions.validationDropdown.items"
      :current="interactions.validationDropdown.current"
      :locale="coreState.locale"
      :x="interactions.validationDropdown.x"
      :y="interactions.validationDropdown.y"
      :width="interactions.validationDropdown.width"
      :height="interactions.validationDropdown.height"
      :boundary-el="wrapperEl"
      @select="interactionsRaw.onValidationDropdownSelect($event)"
      @close="interactionsRaw.closeValidationDropdown()"
    />

    <!-- 数据验证输入信息提示 -->
    <DataValidationInputMessage
      v-if="dvInputTip"
      :title="dvInputTip.title"
      :message="dvInputTip.message"
      :x="dvInputTip.x"
      :y="dvInputTip.y"
      :width="dvInputTip.width"
      :height="dvInputTip.height"
    />

    <!-- 数据验证对话框 -->
    <Teleport to="body">
      <div
        v-if="dvDialogOpen"
        class="cf-modal-mask sp-spreader-overlay"
        :class="{ dark: spTheme === 'dark' }"
        @click.self="dvDialogOpen = false"
      >
        <DataValidationDialog
          :locale="coreState.locale"
          :editable="props.editable"
          :mode="dvDialogMode"
          :rule="dvDialogRule"
          :default-range-text="dvDefaultRangeText"
          @save="onDvSave"
          @clear="onDvClear"
          @cancel="dvDialogOpen = false"
        />
      </div>
    </Teleport>

    <!-- 数据验证出错警告 -->
    <Teleport to="body">
      <div
        v-if="dvAlert"
        class="cf-modal-mask sp-spreader-overlay"
        :class="{ dark: spTheme === 'dark' }"
      >
        <DataValidationAlert
          :locale="coreState.locale"
          :severity="dvAlert.severity"
          :title="dvAlert.title"
          :message="dvAlert.message"
          @resolve="onDvAlertResolve"
        />
      </div>
    </Teleport>

    <!-- 分组校验提示（应用内对话框，替代 window.alert） -->
    <Teleport to="body">
      <div
        v-if="outlineAlert"
        class="cf-modal-mask sp-spreader-overlay"
        :class="{ dark: spTheme === 'dark' }"
      >
        <DataValidationAlert
          :locale="coreState.locale"
          severity="information"
          :title="t(coreState.locale, 'outlineAlertTitle')"
          :message="outlineAlert"
          @resolve="onOutlineAlertResolve"
        />
      </div>
    </Teleport>

    <!-- 行高/列宽浮动设置栏 -->
    <Teleport to="body">
      <Transition name="menu-pop">
        <div
          v-if="interactions.dimPanel"
          class="dim-panel sp-spreader-overlay"
          :class="{ dark: spTheme === 'dark' }"
          :style="{ left: interactions.dimPanel.x + 'px', top: interactions.dimPanel.y + 'px' }"
          @mousedown.stop
          @touchstart.stop
          @click.stop
        >
          <div class="dim-panel__title">
            {{ interactions.dimPanel.type === 'row' ? t(coreState.locale, 'rowHeight') : t(coreState.locale, 'colWidth') }}
          </div>
          <div class="dim-panel__body">
            <input
              :ref="setDimInputRef"
              class="dim-panel__input"
              :class="{ 'dim-panel__input--error': interactions.dimPanel.error }"
              type="number"
              step="1"
              min="1"
              inputmode="numeric"
              :value="interactions.dimPanel.value"
              @input="interactions.onDimInput"
              @keydown="interactions.onDimKeydown"
              @blur="interactions.onDimBlur"
            >
          </div>
          <div
            v-if="interactions.dimPanel.error"
            class="dim-panel__error"
          >
            {{ interactions.dimPanel.error }}
          </div>
          <div class="dim-panel__footer">
            <button
              class="dim-panel__btn dim-panel__btn--primary"
              @click="interactions.applyDimPanel"
            >
              {{ t(coreState.locale, 'ok') }}
            </button>
            <button
              class="dim-panel__btn"
              @click="interactions.closeDimPanel"
            >
              {{ t(coreState.locale, 'cancel') }}
            </button>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
/* 组件独立使用时也按外边框计量，不依赖宿主页面的全局 reset。 */
.spreadsheet-outer { container: spreader / inline-size; flex: 1; display: flex; flex-direction: column; overflow: hidden; height: 100%; min-height: 0; min-width: 0; width: 100%; box-sizing: border-box; background: var(--sp-toolbar-bg); }
/* 地址框与公式栏使用相同的内容高度，边框随浏览器缩放一起取整。 */
.formula-bar { --sp-formula-line-height: 28px; display: flex; align-items: flex-start; gap: 8px; flex: none; padding: 2px var(--sp-chrome-inset) 6px; background: var(--sp-formula-bar-bg); }
.formula-bar__cell-label, .formula-bar__field { box-sizing: border-box; border: 1px solid var(--sp-formula-bar-input-border); border-radius: 5px; }
.formula-bar__cell-label { flex: 0 0 auto; min-width: 52px; max-width: 30%; padding: 0 5px; line-height: var(--sp-formula-line-height); text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--sp-formula-bar-label-color); background: var(--sp-formula-bar-label-bg); user-select: none; }
.formula-bar__field { flex: 1; min-width: 0; display: flex; align-items: flex-start; padding-left: 2px; color: var(--sp-formula-bar-input-color); background: var(--sp-formula-bar-input-bg); }
.formula-bar__field:focus-within { border-color: var(--sp-formula-bar-input-focus-border); }
.formula-bar__buttons { display: flex; visibility: hidden; }
.formula-bar__buttons.is-editing { visibility: visible; }
.formula-bar__btn, .formula-bar__toggle { box-sizing: border-box; flex: 0 0 24px; width: 24px; height: var(--sp-formula-line-height); padding: 0; border: none; border-radius: 4px; background: transparent; color: var(--sp-toolbar-text-secondary); display: grid; place-items: center; cursor: pointer; }
.formula-bar__toggle { border-radius: 0 4px 4px 0; }
.formula-bar__btn:hover, .formula-bar__toggle:hover { background: var(--sp-toolbar-btn-hover-bg); color: var(--sp-toolbar-btn-color); }
.formula-bar__btn--cancel:hover { color: var(--sp-formula-cancel); }
.formula-bar__btn--accept:hover { color: var(--sp-formula-accept); }
.formula-bar__input { flex: 1; min-width: 0; box-sizing: border-box; height: var(--sp-formula-line-height); line-height: 20px; border: none; outline: none; margin: 0; padding: 4px; font-size: 13px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; color: inherit; background: transparent; resize: none; overflow: hidden; }
.formula-bar__input--expanded { height: 68px; overflow: auto; }
@container spreader (max-width: 220px) {
  .formula-bar { gap: 4px; padding-inline: 6px; }
  .formula-bar__cell-label { min-width: 36px; max-width: 44px; }
  .formula-bar__field { display: grid; grid-template-columns: auto minmax(0, 1fr) 24px; }
  .formula-bar__input { grid-column: 2; grid-row: 1; width: 100%; }
  .formula-bar__toggle { grid-column: 3; grid-row: 1; }
  .formula-bar__buttons { display: none; }
  .formula-bar__buttons.is-editing { display: flex; grid-row: 2; grid-column: 1 / -1; justify-self: end; }
}
/* 工具栏、公式栏和标签共 113px。宿主未指定高度时给出 400px 初始视图，有约束时网格可以收缩。 */
.spreadsheet-surface { flex: 1 1 287px; min-height: 0; min-width: 0; display: grid; grid-template: minmax(0, 1fr) var(--sp-rail-size) / minmax(0, 1fr) var(--sp-rail-size); background: var(--sp-scroll-btn-bg); }
.spreadsheet-wrapper { grid-area: 1 / 1; position: relative; overflow: clip; isolation: isolate; background: var(--sp-wrapper-bg); }
.grid-canvas { position: absolute; top: 0; left: 0; display: block; outline: none; cursor: cell; }
.grid-canvas--freeze { pointer-events: none; z-index: 1; }
.grid-canvas:not(.grid-canvas--freeze) { z-index: 0; }
.sp-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.grid-canvas:focus-visible { outline: 2px solid var(--sp-formula-bar-input-focus-border); outline-offset: -2px; }
.v-scrollbar, .h-scrollbar { display: flex; overflow: hidden; min-width: 0; min-height: 0; background: var(--sp-scroll-track-bg); }
.v-scrollbar { grid-area: 1 / 2; flex-direction: column; }
.h-scrollbar { grid-area: 2 / 1; }
.sb-corner { grid-area: 2 / 2; background: var(--sp-scroll-btn-bg); }
.sb-btn { box-sizing: border-box; flex: 0 1 var(--sp-rail-size); min-width: 0; min-height: 0; padding: 0; border: none; background: transparent; display: grid; place-items: center; cursor: pointer; }
.sb-btn:hover { background: var(--sp-scroll-btn-hover-bg, #d0d0d0); }
.sb-btn:active { background: var(--sp-scroll-btn-active-bg, #c0c0c0); }
.sb-arrow { display: block; width: 0; height: 0; }
.sb-arrow--up { border-left: 3px solid transparent; border-right: 3px solid transparent; border-bottom: 4px solid var(--sp-scroll-btn-color, #666); }
.sb-arrow--down { border-left: 3px solid transparent; border-right: 3px solid transparent; border-top: 4px solid var(--sp-scroll-btn-color, #666); }
.sb-arrow--left { border-top: 3px solid transparent; border-bottom: 3px solid transparent; border-right: 4px solid var(--sp-scroll-btn-color, #666); }
.sb-arrow--right { border-top: 3px solid transparent; border-bottom: 3px solid transparent; border-left: 4px solid var(--sp-scroll-btn-color, #666); }
.sb-track { flex: 1; min-width: 0; min-height: 0; position: relative; }
.sb-thumb { position: absolute; border-radius: 8px; background: var(--sp-scroll-thumb); cursor: default; }
.sb-thumb:hover { background: var(--sp-scroll-thumb-hover); }
.sb-thumb--v { left: 2px; right: 2px; }
.sb-thumb--h { top: 2px; bottom: 2px; }
.cell-editor { position: absolute; border: 2px solid var(--sp-cell-editor-border); outline: none; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; color: var(--sp-cell-editor-color); background: var(--sp-cell-editor-bg); box-shadow: 0 0 0 1px var(--sp-cell-editor-shadow); z-index: 10; box-sizing: border-box; min-width: 0; overflow: hidden; padding: 0; margin: 0; -webkit-appearance: none; appearance: none; resize: none; white-space: pre-wrap; word-break: break-all; }
</style>

<style>
.context-menu { position: fixed; z-index: 10000; background: var(--sp-toolbar-bg, #fff); border: 1px solid var(--sp-toolbar-border, #ccc); border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); padding: 4px 0; min-width: 120px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 13px; transform-origin: top left; }
.context-menu__item { padding: 6px 12px; cursor: pointer; color: var(--sp-toolbar-btn-color, #333); white-space: nowrap; position: relative; display: flex; align-items: center; justify-content: space-between; }
.context-menu__item:hover { background: var(--sp-toolbar-btn-hover-bg, #e8f0fe); }
.context-menu__item--disabled { color: var(--sp-toolbar-btn-disabled-color, #bbb); cursor: default; }
.context-menu__item--disabled:hover { background: transparent; }
.context-menu__arrow { margin-left: 8px; margin-right: -2px; width: 12px; height: 12px; fill: var(--sp-toolbar-btn-color, #888); flex: none; }
/* top:-5px = 向下弹出时相对父项上移 1px 后的对齐值；向上弹出时由 interactions.ts 的
   predictCtxSubmenuDir() inline 写 bottom:-5px（等距下移）。两处需保持同步。 */
.context-submenu { display: none; position: absolute; left: 100%; top: -5px; background: var(--sp-toolbar-bg, #fff); border: 1px solid var(--sp-toolbar-border, #ccc); border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); padding: 4px 0; min-width: 100px; z-index: 10001; }
.context-submenu--left { left: auto; right: 100%; }
.context-menu__item:not(.context-menu__item--disabled):hover > .context-submenu { display: block; }
.context-submenu .context-menu__item { justify-content: flex-start; }
.menu-pop-enter-active, .menu-pop-leave-active { transition: opacity 0.12s ease-out, transform 0.12s ease-out; }
.menu-pop-enter-from, .menu-pop-leave-to { opacity: 0; transform: scale(0.9); }

/* 行高/列宽浮动设置栏 */
.dim-panel { position: fixed; z-index: 10002; width: 220px; background: var(--sp-toolbar-bg, #fff); border: 1px solid var(--sp-toolbar-border, #ccc); border-radius: 4px; box-shadow: 0 2px 8px rgba(0,0,0,0.15); padding: 10px 12px; box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; user-select: none; transform-origin: top left; }
.dim-panel__title { font-size: 13px; font-weight: 600; color: var(--sp-toolbar-btn-color, #333); margin-bottom: 8px; }
.dim-panel__body { display: flex; align-items: center; gap: 6px; }
.dim-panel__input { flex: 1; height: 26px; border: 1px solid var(--sp-toolbar-border, #c0c0c0); border-radius: 3px; outline: none; padding: 0 6px; font-size: 13px; color: var(--sp-toolbar-btn-color, #1a1a1a); background: var(--sp-toolbar-bg, #fff); box-sizing: border-box; }
.dim-panel__input:focus { border-color: #0078d7; box-shadow: 0 0 0 1px rgba(0, 120, 215, 0.3); }
.dim-panel__input--error { border-color: #d93025; box-shadow: 0 0 0 1px rgba(217, 48, 37, 0.3); }
.dim-panel__error { margin-top: 6px; font-size: 12px; color: #d93025; line-height: 1.4; }
.dim-panel__footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.dim-panel__btn { height: 26px; padding: 0 14px; border: 1px solid var(--sp-toolbar-border, #ccc); border-radius: 3px; background: var(--sp-toolbar-bg, #fff); color: var(--sp-toolbar-btn-color, #333); font-size: 13px; cursor: pointer; }
.dim-panel__btn:hover { background: var(--sp-toolbar-btn-hover-bg, #f0f0f0); }
.dim-panel__btn--primary { border-color: #0078d7; background: #0078d7; color: #fff; }
.dim-panel__btn--primary:hover { background: #0069c0; }

/* 条件格式对话框遮罩（Teleport 到 body，scoped 无法穿透） */
.cf-modal-mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.25);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10003;
}
</style>
