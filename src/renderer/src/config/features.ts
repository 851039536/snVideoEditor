// 功能元数据单一数据源：首页、侧边导航与页面页头均从此派生
import {
  Home, Scissors, FileVideo, Shield, Image, Globe, Video, AudioLines, Music, Palette, Repeat
} from 'lucide-vue-next'
import type { Component } from 'vue'

/** 功能分组（侧栏分组标题与首页分组共用同一枚举，避免两处漂移） */
export type FeatureGroup = '编辑处理' | '播放与合成' | '获取与加密'

/** 分组展示顺序（首页与侧栏均按此顺序渲染） */
export const FEATURE_GROUPS: FeatureGroup[] = ['编辑处理', '播放与合成', '获取与加密']

export interface FeatureMeta {
  name: string
  path: string
  icon: Component
  color: string
  desc: string
  gradient: string
  /** 所属分组；未设置表示不参与分组（如首页固定置顶） */
  group?: FeatureGroup
}

export const FEATURE_CONFIG: FeatureMeta[] = [
  {
    name: '首页',
    path: '/',
    icon: Home,
    color: 'var(--color-text-primary)',
    desc: '视频编辑工具箱',
    gradient: 'from-accent-blue/10 to-accent-purple/10'
  },
  {
    name: '分割合并',
    path: '/split-merge',
    icon: Scissors,
    color: 'var(--color-accent-blue)',
    desc: '精确切割与无缝拼接',
    gradient: 'from-blue-500/20 to-cyan-500/20',
    group: '编辑处理'
  },
  {
    name: '音频分割合并',
    path: '/audio-split',
    icon: Music,
    color: 'var(--color-accent-light)',
    desc: '音频精确裁剪与拼接',
    gradient: 'from-green-500/20 to-emerald-500/20',
    group: '编辑处理'
  },
  {
    name: '视频压缩',
    path: '/compress',
    icon: FileVideo,
    color: 'var(--color-accent-purple)',
    desc: '智能压缩，多种编码格式',
    gradient: 'from-purple-500/20 to-pink-500/20',
    group: '编辑处理'
  },
  {
    name: '视频转GIF',
    path: '/gif',
    icon: Image,
    color: 'var(--color-warning)',
    desc: '视频片段转高质量动图',
    gradient: 'from-orange-500/20 to-yellow-500/20',
    group: '编辑处理'
  },
  {
    name: '格式转换',
    path: '/convert',
    icon: Repeat,
    color: 'var(--color-accent-blue)',
    desc: '视频/音频格式互转',
    gradient: 'from-teal-500/20 to-cyan-500/20',
    group: '编辑处理'
  },
  {
    name: '色彩调整',
    path: '/color',
    icon: Palette,
    color: 'var(--color-warning)',
    desc: '亮度/对比度/饱和度/色温调节',
    gradient: 'from-amber-500/20 to-rose-500/20',
    group: '编辑处理'
  },
  {
    name: '视频播放',
    path: '/player',
    icon: Video,
    color: 'var(--color-info)',
    desc: '播放普通与加密视频',
    gradient: 'from-red-500/20 to-orange-500/20',
    group: '播放与合成'
  },
  {
    name: '文字转语音',
    path: '/tts',
    icon: AudioLines,
    color: 'var(--color-accent-purple)',
    desc: '文本批量转换为 MP3 语音',
    gradient: 'from-indigo-500/20 to-violet-500/20',
    group: '播放与合成'
  },
  {
    name: '视频下载',
    path: '/download',
    icon: Globe,
    color: 'var(--color-info)',
    desc: 'm3u8 流媒体下载为 MP4',
    gradient: 'from-cyan-500/20 to-blue-500/20',
    group: '获取与加密'
  },
  {
    name: '加密解密',
    path: '/encrypt',
    icon: Shield,
    color: 'var(--color-accent-light)',
    desc: 'AES-256 加密保护视频',
    gradient: 'from-emerald-500/20 to-teal-500/20',
    group: '获取与加密'
  }
]
