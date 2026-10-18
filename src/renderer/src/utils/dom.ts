// DOM 事件辅助工具：键盘快捷键的输入元素守卫

/**
 * 事件目标是否位于输入类元素内（INPUT / TEXTAREA / SELECT / contentEditable）。
 * 快捷键处理器命中时应直接返回，避免在用户输入时误触发。
 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) {
    return false
  }
  return el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}
