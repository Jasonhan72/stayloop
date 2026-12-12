import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'AI 助理能做什么 · Stayloop',
  description: '说一句话、发一份文件，事情就在对话里办完：导入租约、记租金、租客筛查、填申请包、找房、报修。要保存、要发给别人的，等你确认。',
}

export default function AiLayout({ children }: { children: React.ReactNode }) {
  return children
}
