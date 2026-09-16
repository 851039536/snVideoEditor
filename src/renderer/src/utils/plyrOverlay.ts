// Plyr 进度条覆盖节点工具：取容器并清除同类旧节点

/**
 * 取出 Plyr 进度条容器，并清除该容器内指定类名的旧覆盖节点。
 * 仅负责「定位 + 清理」，节点构建由各调用点自行完成；
 * 无可用容器时返回 null，调用点应立即返回（不得触碰 DOM）。
 */
export function prepareProgressOverlay(player: unknown, className: string): HTMLElement | null {
  const progressEl = (player as { elements?: { progress?: HTMLElement } } | null)?.elements?.progress;
  if (!progressEl) {
    return null;
  }
  progressEl.querySelectorAll(`.${className}`).forEach((el): void => {
    el.remove();
  });
  return progressEl;
}
