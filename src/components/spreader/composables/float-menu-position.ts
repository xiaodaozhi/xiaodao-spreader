/**
 * 工具栏「右锚定下拉」浮层定位组合式函数（被多个 picker 复用的公共逻辑）。
 * 依据触发器与边界元素（getFloatBounds）计算 left/right + top：
 * 优先向下弹出，下方空间不足时向上翻转，并做边界夹紧。
 */
import { ref, onMounted, onBeforeUnmount } from 'vue';
import { getFloatBounds, cssRightFromX } from '../core/utils';

export interface FloatMenuPosition {
  /** fixed 定位：右缘（px），与 trigger 右缘对齐后夹回有效右边界 */
  right?: number;
  /** fixed 定位：左缘（px）。默认不使用，仅当右缘锚定不可用时的兜底 */
  left?: number;
  /** fixed 定位：上缘（px） */
  top: number;
  /** 是否向上翻向弹出（trigger 下方放不下且上方有空间） */
  up: boolean;
}

export interface FloatMenuPositionOptions {
  /** 是否仍处于打开状态。关闭时不触发无意义的测量。 */
  isOpen: () => boolean;
  /** 当前触发器，需每次读取以跟随页面滚动后的 client 坐标。 */
  getTrigger: () => HTMLElement | null | undefined;
  /** 当前边界元素。 */
  getBoundary: () => HTMLElement | null | undefined;
  /** 已挂载的菜单，用于重新测量高度和翻向。 */
  getMenu: () => HTMLElement | null | undefined;
}

/**
 * 主弹出菜单（工具栏下拉框：条件格式 / 分组等）的统一定位逻辑。
 *
 * 与 conditional-format-menu.vue 原实现完全同构，抽出来让所有工具栏下拉框复用同一套，
 * 不再各写一套：
 * - 右缘锚定 trigger 右缘（Math.min(r.right, b.right) 夹回有效右边界），top 先落 trigger 下缘 +4；
 * - 传入 menuEl（已挂载、可量高度）后，按「容器∩视口」有效区做上下翻向 + 夹紧：
 *   下方放得下就向下；下方放不下但上方有空间就向上；两边都放不下→夹紧贴顶/贴底兜底。
 *   夹紧下界取 min(b.top + 8, trigger 下缘 + 4)：工具栏按钮在 boundaryEl（表格容器）之上，
 *   此时 b.top + 8 落在按钮下方，若仍以它为下界会把菜单硬推离按钮数十像素（主栏下拉整体下移），
 *   故下界不得高于「紧贴 trigger 下方」这一理想位置。
 *
 * 调用约定（与 cf-menu 一致）：先 place(trigger, boundary) 做初始下落放置，
 * 再于 nextTick 后 place(trigger, boundary, menuEl) 量高翻向。
 */
export function useFloatMenuPosition(options?: FloatMenuPositionOptions) {
  const pos = ref<FloatMenuPosition>({ top: 0, up: false });
  let positionRaf = 0;

  function place(
    triggerEl: HTMLElement,
    boundaryEl: HTMLElement | null | undefined,
    menuEl?: HTMLElement | null,
  ) {
    const b = getFloatBounds(boundaryEl);
    const r = triggerEl.getBoundingClientRect();
    const right = cssRightFromX(Math.min(r.right, b.right));
    if (!menuEl) {
      // 初始放置：向下、不翻向，等 nextTick 量到真实高度再 refine
      pos.value = { right, top: r.bottom + 4, up: false };
      return;
    }
    const h = menuEl.offsetHeight;
    const spaceBelow = b.bottom - r.bottom - 8;
    const spaceAbove = r.top - b.top - 8;
    const up = spaceBelow < h && spaceAbove > 0;
    const ideal = up ? r.top - h - 4 : r.bottom + 4;
    // 下界：以 b.top + 8 为准，但不高于「紧贴 trigger 下方」，否则 trigger 位于有效区之上时
    // （工具栏按钮在表格容器之外）菜单会被 b.top 硬推下去，与按钮脱开一大截。
    const lower = Math.min(b.top + 8, r.bottom + 4);
    const top = Math.max(lower, Math.min(b.bottom - h - 8, ideal));
    pos.value = { right, top, up };
  }

  function refresh() {
    if (!options?.isOpen()) return;
    const trigger = options.getTrigger();
    if (!trigger) return;
    place(trigger, options.getBoundary(), options.getMenu());
  }

  function scheduleRefresh() {
    if (!options || !options.isOpen() || positionRaf) return;
    positionRaf = requestAnimationFrame(() => {
      positionRaf = 0;
      refresh();
    });
  }

  function onViewportChange() {
    scheduleRefresh();
  }

  onMounted(() => {
    if (!options) return;
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    window.visualViewport?.addEventListener('resize', onViewportChange);
    window.visualViewport?.addEventListener('scroll', onViewportChange);
  });

  onBeforeUnmount(() => {
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
    window.visualViewport?.removeEventListener('resize', onViewportChange);
    window.visualViewport?.removeEventListener('scroll', onViewportChange);
    if (positionRaf) cancelAnimationFrame(positionRaf);
  });

  return { pos, place, refresh };
}
