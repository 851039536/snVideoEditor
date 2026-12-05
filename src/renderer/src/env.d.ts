/// <reference types="vite/client" />
/// <reference path="../../preload/index.d.ts" />

/** 构建期注入的应用版本（来源：package.json 的 version，见 electron.vite.config.ts） */
declare const __APP_VERSION__: string

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}
