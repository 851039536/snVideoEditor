// 自动消失提示控制单元：单个提示值的展示、定时隐藏与手动关闭
import { ref, type Ref } from 'vue';

/**
 * 创建“展示后自动消失”的提示控制器。
 * show 会先清掉上一轮定时器再赋值，hide 清定时器并置空；
 * 不绑定组件生命周期，卸载时由调用方调用 hide 兜底清理。
 */
export function useAutoDismissNotice<T>(durationMs: number): {
  value: Ref<T | null>;
  show: (payload: T) => void;
  hide: () => void;
} {
  const value = ref(null) as Ref<T | null>;
  let timer: ReturnType<typeof setTimeout> | null = null;

  /** 清除定时器并置空提示 */
  function hide(): void {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    value.value = null;
  }

  /** 展示提示并重新开始倒计时（重复调用以最后一次为准） */
  function show(payload: T): void {
    hide();
    value.value = payload;
    timer = setTimeout(hide, durationMs);
  }

  return { value, show, hide };
}
