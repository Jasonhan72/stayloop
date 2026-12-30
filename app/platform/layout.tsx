import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: '产品 · 一个 AI 助理，八个产品，一条流程 · Stayloop',
  description: 'AI 助理、房源、租客筛查、租客护照、租约与租金记录、维修与服务网络、找经纪和服务商、Stayloop API：每个产品是什么、给谁用、从哪里进。租前到续约在同一条对话和同一条审批链里。',
}

export default function PlatformLayout({ children }: { children: React.ReactNode }) {
  return children
}
