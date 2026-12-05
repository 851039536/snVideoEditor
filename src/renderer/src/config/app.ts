// 应用身份常量：应用名与版本号的单一数据源，SideNav/TitleBar/HomeView 共用
export const APP_NAME = 'SN Video Editor'

/** 版本号来自 package.json，构建期由 electron.vite.config.ts 注入，禁止在组件内硬编码 */
export const APP_VERSION = __APP_VERSION__
