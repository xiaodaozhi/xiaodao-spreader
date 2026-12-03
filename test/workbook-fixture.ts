import { ref, type Ref } from 'vue';
import { createCoreState } from '../src/components/spreader/composables/core-state';
import { createUndoStyles } from '../src/components/spreader/composables/undo-styles';
import { createSheetsOps } from '../src/components/spreader/composables/sheets-ops';
import { createBordersMerge } from '../src/components/spreader/composables/borders-merge';
import { createFindReplace } from '../src/components/spreader/composables/find-replace';
import type { SheetModelData, RuntimeSheetState } from '../src/components/spreader/core/types';

// ============ 全栈辅助（core-state + undo-styles + sheets-ops + borders-merge + find-replace） ============
// 与 data-validation-integration.test.ts 的 fullStack 同构，额外接上 borders-merge / find-replace。
export function fullStack(editable = true) {
    const s = createCoreState(
        { colCount: 26, rowCount: 200, editable },
        { colCount: 26, rowCount: 200, theme: 'light', locale: 'zh-CN' },
    );
    s.clampScroll = (sx, sy) => {
        if (sx !== null) s.scrollX.value = Math.max(0, sx);
        if (sy !== null) s.scrollY.value = Math.max(0, sy);
    };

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
            id: '', name, cells: {}, merges: {}, styles: [{}], borders: [{}],
            selection: null, activeCell: { col: 0, row: 0 },
            scrollX: 0, scrollY: 0, colWidths: {}, rowHeights: {}, colCount: 0, rowCount: 0, freeze: { rows: 0, cols: 0 }, filter: null,
            conditionalFormats: [], dataValidations: [], rowOutlines: [], columnOutlines: [], notes: {},
        }),
    };

    const us = createUndoStyles(s, sheetsCtx);
    const modelData = ref<SheetModelData[]>([]);
    const so = createSheetsOps(s, us, modelData);
    sheetsCtx.sheets = so.sheets;
    sheetsCtx.activeSheetIndex = so.activeSheetIndex;
    sheetsCtx.saveSheet = so.saveSheet;
    sheetsCtx.loadSheet = so.loadSheet;
    sheetsCtx.mkSheet = so.mkSheet;

    const bm = createBordersMerge(s, us);
    const fr = createFindReplace(s, us, so);

    return { s, us, so, bm, fr, modelData };
}
