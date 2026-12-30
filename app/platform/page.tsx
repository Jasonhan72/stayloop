'use client'

// /platform — 「产品」: what Stayloop is, on one page.
//
// The structure is the one decided on 2026-09-23: two products, one flow — the lifecycle
// (租前 · 租中 · 租后, one conversation and one approval spine across the whole tenancy) and the
// Stayloop API (the same facts and rules, callable by partners).
//
// 2026-11-24 (user: 「把这个产品单独为一个页面，这些菜单项放在产品页面里，你要重新设计一下产品页面的 UI」): the
// header's 「产品」 leads here and nowhere else, so the product modules are presented here, one
// block each — the list is lib/nav/siteNav.ts PRODUCT_PAGE_MODULES (the product list without this
// page). 房源 and 租客筛查 are not on that list and appear nowhere on this page, the lifecycle section
// included: they are the header row's own items. The page:
//   hero + ask bar + jump links → the modules → the lifecycle → what runs through it → the API →
//   resources → the four role pages.
// The same day (user: 「所有产品页面里的模块，都要能在 AI 对话里调用…是不是在产品页，要加上 AI 对话的功能？或者用
// 已经有的 AI 主对话？」): the page does not get a conversation of its own — a person has one AI Agent.
// It gets doors into that conversation: one ask bar under the headline (components/agent/AskBar),
// and under each module the sentences that start it (lib/agent/productModules.ts — the list the
// assistant's own prompt is built from), each a link that sends the sentence as that role.
// Every capability listed links to the page that actually does it and carries its real status;
// nothing here is a promise.
//
// 2026-12-30 (user: 「产品这个菜单的页面，需要重做，第1，介绍我们的主要产品，要带图片，可以和首页一样的 3d 动画图…第2，每个
// 主要产品都要有介绍，也要有入口，第3，所有的 UI/UX 都需要重新设计制作，现在的太简单。要和首页类似的」): the page is rebuilt
// on the homepage's language — white and pale-blue bands, one product per band, picture and words alternating:
//   hero (headline, ask bar, the eight products turning in a 3D ring — components/platform/ProductOrbit)
//   → 01 the AI Agent → 02 房源 → 03 租客筛查 → 04–07 the modules → 08 the API → the whole flow → what runs through it → four doors.
// Eight products: the AI Agent is the first (it is what the others are reached through), then the header
// row's own two — 房源 and 租客筛查 (HEADER_PRODUCTS; kept off this page from 2026-11-24 until the user, asked
// on 2026-12-30, said 「加上这两个」) — then the five modules of the list. The list itself (lib/nav/siteNav.ts)
// and the footer's columns are unchanged: the two are still the header's items, not modules of the list.
// Each product's picture is a 3D scene of the film's own cast with the product in front of it
// (components/platform/ProductStage): the homepage's phone playing that product's scene — the real chat and
// cards, in a sample's state — the real approval card, or an answer the API really gives. The scenes are
// public/home/products/*.webp (scripts/demo/product-scenes.mjs). What a block says, who it is for and its
// door are unchanged in kind: MODULE below, plus ART for the picture and the one paragraph a band has room for.
import Link from 'next/link'
import type { ReactNode } from 'react'
import Header from '@/components/Header'
import Footer from '@/components/Footer'
import AskBar from '@/components/agent/AskBar'
import { ROLE_LABEL } from '@/components/home/HeroComposer'
import dynamic from 'next/dynamic'
import ProductOrbit, { type OrbitItem } from '@/components/platform/ProductOrbit'
import ProductStage from '@/components/platform/ProductStage'
import type { SceneKey } from '@/lib/home/inChat'
import { eyebrowFor } from '@/lib/ui/eyebrow'
import { useT, type Lang } from '@/lib/i18n'
import { PRODUCT_PAGE_MODULES, RESOURCE_NAV } from '@/lib/nav/siteNav'
import { PROVIDER_ACCENT, ROLE_THEME } from '@/lib/roleTheme'
import { moduleInChat, type ModuleAsk } from '@/lib/agent/productModules'
import ListingCardView from '@/components/listings/ListingCardView'
import { inChatOnPage } from '@/lib/agent/inChatIndex'
import InChatLine from '@/components/agent/InChatLine'
import { assistantPromptHref } from '@/lib/homeDeepLink'

type Bi = { zh: string; en: string }
const pick = (b: Bi, lang: Lang) => (lang === 'zh' ? b.zh : b.en)

type Cap = { t: Bi; href: string; status?: 'demo' | 'soon' }
type Stage = { key: string; eyebrow: string; title: Bi; lead: Bi; caps: Cap[] }

const STAGES: Stage[] = [
  {
    key: 'pre',
    eyebrow: 'LEASING · 租前',
    title: { zh: '租前', en: 'Before the lease' },
    // 房源 and 租客筛查 have items of their own in the header row and are not repeated on this page
    // (user, 2026-11-24, twice: 「房源和租客筛选已经在头部菜单里有了，不要再放进产品页面里了」) — so this stage
    // lists what else happens before a lease, and nothing here links to /listings or /screening.
    lead: { zh: '带着一份申请包去申请；想有人帮忙，就找一位核验过注册的经纪。', en: 'Apply with one applicant pack; when you want help, find an agent whose registration was checked.' },
    caps: [
      { t: { zh: '申请包 · 填一次，申请时自动带入', en: 'Applicant pack · filled in once, carried into each application' }, href: '/tenant/passport' },
      { t: { zh: '找经纪 · 人工核验过注册的租赁经纪，站内联系', en: 'Find an agent · leasing agents whose registration was checked by hand, reachable on Stayloop' }, href: '/agents' },
      { t: { zh: '决定通知 · 固定合规声明', en: 'Decision notice · fixed compliance wording' }, href: '/rules' },
    ],
  },
  {
    key: 'mid',
    eyebrow: 'LIVING · 租中',
    title: { zh: '租中', en: 'During the lease' },
    lead: { zh: '标准租约到电子签，双签即成在管租约。', en: 'Standard lease to e-signature; both signatures create a managed tenancy.' },
    caps: [
      { t: { zh: '安省标准租约起草 · 保存前规则检查', en: 'Ontario standard lease drafting · rule checks on save' }, href: '/landlord/leases/new' },
      { t: { zh: '电子签 · 租客凭链接签、房东回签', en: 'E-signature · tenant by link, landlord countersigns' }, href: '/landlord/leases' },
      { t: { zh: '在管租约 · 双方确认的共享中心', en: 'Managed tenancy · a shared hub both sides confirmed' }, href: '/leases/import' },
      { t: { zh: '租金记录 · 持续迟付法定定义提示', en: 'Rent ledger · statutory persistent-late flag' }, href: '/leases/import' },
      { t: { zh: '报修工单', en: 'Maintenance tickets' }, href: '/tenant/maintenance' },
      { t: { zh: '维修派单 · 已核验服务商或自己的联系人 · 报价须批准 · RTA s.27 进入通知 · 验收', en: 'Repair dispatch · verified providers or your own contacts · quotes need approval · RTA s.27 entry notice · acceptance' }, href: '/services' },
      { t: { zh: '找物业管理服务与专业服务 · 资质人工核验，直接联系', en: 'Find property maintenance and professional services · credentials checked by hand, contact them directly' }, href: '/providers' },
      { t: { zh: '租金提醒 · 批准后才发', en: 'Rent reminders · sent only after approval' }, href: '/landlord/todo' },
    ],
  },
  {
    key: 'post',
    eyebrow: 'RENEWAL · 租后',
    title: { zh: '租后', en: 'Renewal and after' },
    lead: { zh: '到期前 120 天起自动跟进，租史变成下一次的信用。', en: 'Automatic follow-ups from 120 days out; the tenancy becomes credit for the next one.' },
    caps: [
      { t: { zh: '续约 90 / 60 / 30 天触点 · 方案 A/B', en: 'Renewal touchpoints at 90 / 60 / 30 days · options A/B' }, href: '/landlord/leases' },
      { t: { zh: '涨租按生效年份指导比例 · N1 截止日', en: 'Rent guideline by effective year · N1 deadline' }, href: '/rules' },
      { t: { zh: 'N 表工具箱 · N1 / N2 / N4 / N12 / N13', en: 'N-form toolbox · N1 / N2 / N4 / N12 / N13' }, href: '/landlord/leases' },
      { t: { zh: '退租 · N9 60 天', en: 'Move-out · N9, 60 days' }, href: '/rules' },
      { t: { zh: '租客护照 · 已确认租史，只读分享', en: 'Tenant passport · confirmed tenancy, read-only sharing' }, href: '/tenant/passport' },
    ],
  },
]

// The three tiers as /stayloop-api states them (2026-11-24: the section had kept an older count and listed /screen as open).
const API_POINTS: { code: string; t: Bi }[] = [
  { code: 'GET /rules · POST /listings/compliance · … + MCP', t: { zh: '第一档 · 七个端点和一个 MCP 端点：规则、合规检查、日期算术、租金基准。免费、无需密钥、不存个人信息', en: 'Tier 1 · seven endpoints and one MCP endpoint: rules, compliance checks, date arithmetic, rent benchmarks. Free, keyless, stores no personal data' } },
  { code: 'POST /passport/verify', t: { zh: '第二档 · 申请人出示的核验结论：需要合作方密钥和申请人本人授权，只回结论不回文件', en: 'Tier 2 · applicant-presented verification: needs a partner key and the applicant’s own authorisation; conclusions, never documents' } },
  { code: 'POST /screen', t: { zh: '第三档 · 合作方发起筛查：Stayloop 完成《消费者报告法》注册前暂不开放', en: 'Tier 3 · partner-initiated screening: not open until Stayloop’s Consumer Reporting Act registration is complete' } },
]

function StatusTag({ s, lang }: { s?: 'demo' | 'soon'; lang: Lang }) {
  if (!s) return null
  const zh = lang === 'zh'
  return (
    <span className={'ml-1.5 inline-block rounded-full border px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-wider ' + (s === 'demo' ? 'border-amber-300 text-amber-700' : 'border-line-divider text-body-3')}>
      {s === 'demo' ? (zh ? '示范' : 'demo') : (zh ? '即将' : 'soon')}
    </span>
  )
}

// ── the modules, as the page presents them ───────────────────────────────────
type Who = 'tenant' | 'landlord' | 'agent' | 'provider'
const WHO: Record<Who, { label: Bi; color: string }> = {
  tenant: { label: { zh: '租客', en: 'Tenants' }, color: ROLE_THEME.tenant.accent },
  landlord: { label: { zh: '房东', en: 'Landlords' }, color: ROLE_THEME.landlord.accent },
  agent: { label: { zh: '经纪', en: 'Agents' }, color: ROLE_THEME.agent.accent },
  provider: { label: { zh: '服务商', en: 'Providers' }, color: PROVIDER_ACCENT },
}
const ICON = (d: string) => (
  <svg aria-hidden width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {d.split('|').map((x, i) => <path key={i} d={x} />)}
  </svg>
)
/** What each module's block says beyond its name and one line (those come from the list): who it is for, three things it does, and its door. */
const MODULE: Record<string, { id: string; icon: ReactNode; color: string; tint: string; who: Who[]; note?: Bi; points: Bi[]; cta: Bi; more?: { href: string; t: Bi } }> = {
  '/listings': {
    id: 'listings', color: '#00ACE4', tint: '#E6F7FD', who: ['tenant', 'landlord', 'agent'],
    icon: ICON('M3 10.5 12 3l9 7.5|M5 9.5V21h14V9.5|M10 21v-6h4v6'),
    points: [
      { zh: '公开目录里的每一套都经工作人员人工核验，有照片才上线', en: 'Every home in the public catalogue is checked by hand, and none goes up without photos' },
      { zh: '在对话里说出城市、预算和户型，AI 助理把房源卡放在回复下面；别的网站读来的会标明「外部房源 · 未经 Stayloop 核验」', en: 'Say the city, the budget and the size in the conversation and the AI Agent puts listing cards under its reply; anything read from another site is marked “External listing · not verified by Stayloop”' },
      { zh: '房东发布的房源先进人工核验；改了地址或租金要重新核验', en: 'A landlord’s listing goes to a human check first, and goes back to it when the address or the rent changes' },
    ],
    cta: { zh: '浏览房源', en: 'Browse listings' },
    more: { href: '/dashboard', t: { zh: '你是房东？发布房源', en: 'A landlord? Publish a listing' } },
  },
  '/screening': {
    id: 'screening', color: ROLE_THEME.landlord.accent, tint: '#E6F5EF', who: ['landlord', 'agent'],
    note: { zh: '房东，或注册有效的持牌经纪', en: 'Landlords, or agents with a live registration' },
    icon: ICON('M12 3l8 3v6c0 4.5-3.2 8-8 9-4.8-1-8-4.5-8-9V6z|M9 12l2 2 4-4'),
    points: [
      { zh: '把申请人的材料交上来，得到一份四项计分的报告：付款能力、信用、租务与司法历史、核验', en: 'Hand in the applicant’s documents and get a report scored on four things: ability to pay, credit, tenancy and court history, verification' },
      { zh: '没有硬性的收入比或信用分截止线；报告给的是依据，租不租由你决定', en: 'No hard income ratio and no credit-score cut-off: the report gives the grounds, and the decision is yours' },
      { zh: '申请人要先收到书面通知；免费档每月可以筛查 3 份', en: 'The applicant is told in writing first; the free plan covers 3 screenings a month' },
    ],
    cta: { zh: '了解租客筛查', en: 'About screening' },
    more: { href: '/consumer-rights#method', t: { zh: '筛查方法', en: 'How screening works' } },
  },
  '/tenant/passport': {
    id: 'passport', color: ROLE_THEME.tenant.accent, tint: '#F3EEFF', who: ['tenant'],
    icon: ICON('M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z|M8.5 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z|M5.5 16a3 3 0 0 1 6 0|M14 9h4|M14 13h4'),
    points: [
      { zh: '自述、材料和同意书填一次，以后每次申请自动带入', en: 'Your details, documents and consent, filled in once and carried into every application' },
      { zh: '只读分享链接：对方看到的是姓名缩写和双方确认过的付租记录', en: 'A read-only share link: the other side sees initials and the rent record both sides confirmed' },
      { zh: '可以预览，也可以打印导出', en: 'Preview it, or print and export it' },
    ],
    cta: { zh: '打开租客护照', en: 'Open the passport' },
  },
  '/leases/import': {
    id: 'leases', color: ROLE_THEME.landlord.accent, tint: '#E6F5EF', who: ['landlord', 'tenant', 'agent'],
    icon: ICON('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z|M14 2v6h6|M9 15l2 2 4-4'),
    points: [
      { zh: '上传签好的租约，AI 助理读出信息，你确认后才保存', en: 'Upload the signed lease; the AI Agent reads it and nothing is saved until you confirm' },
      { zh: '对方加入并确认后，记录是双方共同的；对话、报修、租金提醒都在这里', en: 'Once the other side joins and confirms, the record belongs to both; messages, repairs and rent reminders live here' },
      { zh: '房东每月记租金，需要时导出记录。Stayloop 不经手资金', en: 'The landlord records the rent each month and exports the record when needed. Stayloop handles no money' },
    ],
    cta: { zh: '导入租约', en: 'Import a lease' },
  },
  '/services': {
    id: 'services', color: PROVIDER_ACCENT, tint: '#FFF1E6', who: ['landlord', 'tenant', 'provider'],
    note: { zh: '试点 · 多伦多及周边', en: 'Pilot · Toronto and nearby' },
    icon: ICON('M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94z'),
    points: [
      { zh: '租客报修变成工单，房东派给核验过的服务商或自己的联系人', en: 'A tenant’s repair request becomes a ticket the landlord dispatches to a verified provider or their own contact' },
      { zh: '报价要房东批准；上门前按法规发进入通知；完工后验收', en: 'Quotes need the landlord’s approval; the entry notice goes out as the law requires; the work is accepted when done' },
      { zh: '不抽成，费用由双方线下结算', en: 'No commission; payment is settled between the two sides' },
    ],
    cta: { zh: '了解服务网络', en: 'About the network' },
  },
  '/agents': {
    id: 'directory', color: ROLE_THEME.agent.accent, tint: '#EAF1FF', who: ['tenant', 'landlord', 'agent', 'provider'],
    icon: ICON('M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z|M2 21v-2a4 4 0 0 1 4-4h4|M17 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M22 22l-2.8-2.8'),
    points: [
      { zh: '经纪：注册由工作人员人工核验，在站内直接发消息', en: 'Agents: registration checked by hand, reachable by message on Stayloop' },
      { zh: '物业管理服务与专业服务：资质人工核验，登录后查看和联系', en: 'Property maintenance and professional services: credentials checked by hand, shown once you sign in' },
      { zh: '排序固定，不排名，也不收排名费', en: 'A fixed order: no ranking, and no fee for position' },
    ],
    cta: { zh: '去找人', en: 'Open the directory' },
    more: { href: '/onboard', t: { zh: '你是经纪或服务商？申请加入', en: 'An agent or a provider? Apply to join' } },
  },
  '/stayloop-api': {
    id: 'api', color: '#93C5FD', tint: 'rgba(255,255,255,0.08)', who: [],
    icon: ICON('M8 8l-4 4 4 4|M16 8l4 4-4 4|M13.5 5l-3 14'),
    points: [],
    cta: { zh: '了解 Stayloop API', en: 'About Stayloop API' },
  },
}
const Check = ({ color }: { color: string }) => (
  <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="mt-[3px] flex-none"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
)
// ── the pictures ─────────────────────────────────────────────────────────────
type Step = { h: Bi; p: Bi }
/** A module's picture and the paragraph beside it: the scene, one true line floating on it, and what stands in front. */
const ART: Record<string, { img: string; alt: Bi; chip: Bi; lead: Bi; scenes?: SceneKey[]; side?: 'left' | 'right'; steps?: Step[]; card?: boolean }> = {
  '/listings': {
    img: '/home/products/listings.webp',
    alt: { zh: '租客 Mia 在一套明亮的空公寓里看房，经纪 David 在门口', en: 'Mia, a tenant, viewing a bright empty apartment with David, an agent, at the door' },
    chip: { zh: '人工核验 · 有照片才上线', en: 'Checked by hand · no photos, no listing' },
    lead: { zh: '找房从这里开始：可以在目录里筛，也可以直接告诉 AI 助理你要什么样的房子。看中了，申请时自动带上你的申请包。', en: 'Finding a home starts here: filter the catalogue, or just tell the AI Agent what you are looking for. When one fits, your applicant pack is carried into the application.' },
    side: 'right',
    card: true,
  },
  '/screening': {
    img: '/home/products/screening.webp',
    alt: { zh: '房东 Sarah 在书桌前看几页申请材料，旁边是笔记本电脑和一只熊猫玩偶', en: 'Sarah, a landlord, reading a few application pages at her desk beside a laptop and a plush panda' },
    chip: { zh: '申请人先收到书面通知，才能开始', en: 'It starts only after the applicant is told in writing' },
    lead: { zh: '换租客的时候用：工资单、在职信、银行流水、信用报告交上来，AI 读出事实，分数由固定规则算，每一项都写明依据。', en: 'For when a tenant changes: pay stubs, the employment letter, bank statements and the credit report go in, the AI reads the facts, fixed rules do the scoring, and every item states its grounds.' },
    scenes: ['screening'],
    side: 'left',
  },
  '/tenant/passport': {
    img: '/home/products/passport.webp',
    alt: { zh: '租客 Mia 在书桌前把材料收进一个文件夹', en: 'Mia, a tenant, putting her documents into one folder at her desk' },
    chip: { zh: 'AI 读出的每一项，你确认才写入', en: 'Whatever the AI reads is written only when you confirm' },
    lead: { zh: '把自述、材料和同意书整理成一份申请包。看中哪套房，申请时自动带入，不用每次重填。', en: 'Your details, documents and consent become one applicant pack. When you apply for a home it is carried in — nothing to fill in twice.' },
    scenes: ['pack'],
    side: 'left',
  },
  '/leases/import': {
    img: '/home/products/lease.webp',
    alt: { zh: '房东 Sarah 在餐桌上把钥匙交给租客 Mia，桌上是签好的租约', en: 'Sarah, a landlord, handing the keys to Mia across a table with the signed lease on it' },
    chip: { zh: '确认导入之前，什么都不保存', en: 'Nothing is saved until you confirm' },
    lead: { zh: '已经在租的房子，从导入签好的租约开始：之后每月记一笔租金，需要时把记录导出来。', en: 'For a home that is already let, start by bringing in the signed lease; then record the rent each month and export the record when you need it.' },
    scenes: ['lease', 'rent'],
    side: 'right',
  },
  '/services': {
    img: '/home/products/repair.webp',
    alt: { zh: '服务商带着工具箱上门，租客 Mia 开门迎接', en: 'A contractor arriving with his toolbox as Mia opens the door' },
    chip: { zh: '报价要房东批准才开工', en: 'No work starts before the landlord approves the quote' },
    lead: { zh: '租客报修，房东派单，服务商报价、上门、完工，一张工单一条时间线，三方看到的是同一份。', en: 'The tenant reports, the landlord dispatches, the provider quotes, arrives and finishes: one work order, one timeline, the same for all three.' },
    side: 'right',
    steps: [
      { h: { zh: '报修', en: 'Reported' }, p: { zh: '租客说清哪里坏了，可以附照片', en: 'The tenant says what broke, with photos if any' } },
      { h: { zh: '派单与报价', en: 'Dispatch and quote' }, p: { zh: '房东选服务商，对方报价', en: 'The landlord picks a provider, who quotes' } },
      { h: { zh: '批准与进入通知', en: 'Approval and entry notice' }, p: { zh: '房东批准后，按法规通知租客上门时间', en: 'Once approved, the tenant gets the entry notice the law requires' } },
      { h: { zh: '完工验收', en: 'Done and accepted' }, p: { zh: '房东确认完工，费用线下结算', en: 'The landlord accepts the work; payment is settled directly' } },
    ],
  },
  '/agents': {
    img: '/home/products/directory.webp',
    alt: { zh: '经纪 David、一位维修师傅和一位法律服务人员站在公寓大堂', en: 'David, an agent, with a tradesperson and a paralegal in a condo lobby' },
    chip: { zh: '排序固定 · 不收排名费', en: 'A fixed order · no fee for position' },
    lead: { zh: '需要人帮忙时，在同一个目录里找：经纪、物业管理服务、专业服务，资质都由工作人员人工核验。', en: 'When you need a person, one directory has them: agents, property maintenance and professional services, each with credentials checked by hand.' },
    scenes: ['directory'],
    side: 'right',
  },
  '/stayloop-api': {
    img: '/home/products/api.webp',
    alt: { zh: '一位开发者在电脑前，桌上的公寓模型由光线连到电脑', en: 'A developer at a desk, model apartment buildings linked to the laptop by lines of light' },
    chip: { zh: '第一档免费 · 不用密钥', en: 'Tier 1 is free · no key' },
    lead: { zh: '', en: '' },
  },
}

/** The header row's own two — 房源 and 租客筛查. They are not on the product list (lib/nav/siteNav.ts keeps them in
 *  SHORTCUT_NAV, and the footer keeps them in a column of their own); since 2026-12-30 this page presents them too,
 *  right after the AI Agent (the user, asked: 「加上这两个」). Their names are the header's. */
const HEADER_PRODUCTS: { key: string; href: string; desc: Bi }[] = [
  { key: 'foot.listings', href: '/listings', desc: { zh: '核验过的房源，说出条件就能找', en: 'Verified homes; say what you need and find one' } },
  { key: 'foot.screening', href: '/screening', desc: { zh: '把材料读成一份四项计分的报告，决定由你做', en: 'Documents read into a four-part report; the decision stays yours' } },
]
/** How to open on these two in the conversation: questions that carry nobody's facts (the rule of lib/agent/productModules.ts). */
const HEADER_ASKS: Record<string, ModuleAsk[]> = {
  '/listings': [
    { role: 'tenant', ask: { zh: '我想找房，要告诉你哪些条件？', en: 'I am looking for a home — what should I tell you?' } },
    { role: 'landlord', ask: { zh: '我想发布一套房源，要准备什么？', en: 'I want to publish a listing — what do I need?' } },
  ],
  '/screening': [
    { role: 'landlord', ask: { zh: '我想筛查一位申请人，要准备哪些材料？', en: 'I want to screen an applicant — which documents do I need?' } },
    { role: 'agent', ask: { zh: '替房东客户筛查申请人，要注意什么？', en: 'Screening an applicant for a landlord client — what should I mind?' } },
  ],
}
/** The product's own listing card (components/listings/ListingCardView), in a sample state: not a home anyone can rent. */
function ListingSample({ zh }: { zh: boolean }) {
  return (
    <div inert aria-hidden className="relative max-sm:hidden" data-testid="platform-listing-sample">
      <span className="absolute right-2 top-2 z-10 rounded-full bg-ink/80 px-2 py-0.5 text-[11px] font-semibold text-white">{zh ? '示例' : 'Sample'}</span>
      <ListingCardView
        zh={zh}
        href="/listings"
        image="/home/film/showing.webp"
        fav={false}
        onToggleFav={() => {}}
        kicker={zh ? '示例房源' : 'Sample listing'}
        title={zh ? '示例街 100 号 · 两居室' : '100 Sample St · two bedrooms'}
        price={2450}
        size={[{ key: 'bed', text: zh ? '2 卧' : '2 bed', short: '2' }, { key: 'bath', text: zh ? '1 浴' : '1 bath', short: '1' }]}
        note={{ text: zh ? '示例数据，不是在架的房源' : 'Sample data, not a home on the shelf', tone: 'info' }}
      />
    </div>
  )
}

/** The first product. It is not a module of the list: it is what the modules are reached through, and /ai is its page. */
const AGENT = {
  id: 'agent',
  img: '/home/products/agent.webp',
  alt: { zh: '房东 Sarah 晚上在沙发上看手机，身边坐着一只熊猫玩偶，几张发光的卡片浮在空中', en: 'Sarah, a landlord, on her sofa in the evening with her phone, a plush panda beside her and glowing cards in the air' } as Bi,
  name: { zh: 'AI 助理', en: 'AI Agent' } as Bi,
  tagline: { zh: '说一句话，事情就在对话里办完', en: 'Say it once. It gets done in the conversation' } as Bi,
  chip: { zh: '你批准才执行 · 60 秒内可撤销', en: 'Nothing runs until you approve · 60 seconds to undo' } as Bi,
  lead: { zh: '每个人有一个自己的 AI 助理。签好的租约、工资单直接发给它：它读出内容、填好卡片，你核对确认后才保存。', en: 'Everyone has an AI Agent of their own. Send it a signed lease or a pay stub: it reads the file and fills in a card, and nothing is saved until you have checked and confirmed.' } as Bi,
  points: [
    { zh: '在对话里办完：导入租约、记租金、填申请包、找经纪和师傅、找房、报修', en: 'Finished in the conversation: bringing a lease in, recording rent, filling the applicant pack, finding agents and trades, finding a home, reporting a repair' },
    { zh: '会影响到别人的事先变成一张卡：你批准才执行，60 秒内可撤销，每一步写进审计记录', en: 'Anything that reaches another person becomes a card first: it runs when you approve, can be undone for 60 seconds, and every step is in the audit record' },
    { zh: '例行任务按你定的时间运行；记忆跟着你这个人，不跟着某一个身份', en: 'Routines run when you say; its memory follows you, not one of your roles' },
  ] as Bi[],
}

/** What runs through every product. */
const THROUGH: { h: Bi; p: Bi }[] = [
  { h: { zh: '一条对话', en: 'One conversation' }, p: { zh: '一个 AI 助理跟着你的三种身份：租客、房东、经纪的事都由它办，只对你负责；记忆与画像跨身份延续，各身份的流程与数据分开。', en: 'One AI Agent across your hats — tenant, landlord, agent — answering only to you; memory and profile carry across, while each hat’s workflow and data stay separate.' } },
  { h: { zh: '一条审批链', en: 'One approval chain' }, p: { zh: '发信、发租约、发续约函先变成卡片：预览正文 → 批准 → 60 秒可撤销 → 执行 → 审计。', en: 'Emails, leases and renewal letters become cards: preview → approve → 60-second undo → execute → audit.' } },
  { h: { zh: '一套规则', en: 'One rule set' }, p: { zh: '安省 RTA、OHRC 与《消费者报告法》的规则是单一来源，发布检查、租约草稿、通知信和 API 引用同一份。', en: 'Ontario RTA, OHRC and Consumer Reporting Act rules live in one place, cited by publish checks, lease drafts, notices and the API alike.' } },
]

/** The four role pages, in the header's order, each with its scene from the film. */
const DOORS: { href: string; who: Who; img: string; label: Bi; alt: Bi }[] = [
  { href: '/tenant', who: 'tenant', img: '/home/film/mia-sofa.webp', label: { zh: '我是租客', en: 'I’m a tenant' }, alt: { zh: '租客 Mia 在沙发上用电脑', en: 'Mia, a tenant, on the sofa with her laptop' } },
  { href: '/landlord', who: 'landlord', img: '/home/film/sarah-report.webp', label: { zh: '我是房东', en: 'I’m a landlord' }, alt: { zh: '房东 Sarah 在看文件', en: 'Sarah, a landlord, reading a document' } },
  { href: '/agent', who: 'agent', img: '/home/film/david-lobby.webp', label: { zh: '我是经纪', en: 'I’m an agent' }, alt: { zh: '经纪 David 在公寓大堂', en: 'David, an agent, in a condo lobby' } },
  { href: '/services', who: 'provider', img: '/home/film/provider-repair.webp', label: { zh: '我是服务商', en: 'I’m a provider' }, alt: { zh: '服务商在修水槽', en: 'A contractor fixing a sink' } },
]

// The approval card of the homepage's 「它提议，你决定」 panel — the product's own card, inert and marked 「示例」.
const ApprovalSample = dynamic(() => import('@/components/home/ApprovalSample'), { ssr: false, loading: () => <div aria-hidden className="h-[300px] rounded-[20px] bg-white" /> })

/** zero-width space: where a Chinese heading may break */
const Z = '\u200b'
const H2 = 'sl-type-head text-[28px] leading-[1.18] text-ink sm:text-[44px] sm:leading-[1.12]'
const LEAD = 'sl-type-text text-[16px] leading-[1.7] text-body-3 sm:text-[18px]'
/** one product's band: picture and words side by side from lg */
const BAND = 'mx-auto grid max-w-[1180px] items-center gap-10 px-5 py-14 sm:px-7 sm:py-24 lg:grid-cols-2 lg:gap-20 lg:py-28'
const NAME = 'sl-type-head mt-3 text-[32px] leading-[1.12] text-ink sm:text-[44px]'
const TAGLINE = 'sl-type-head mt-3 max-w-[560px] text-[18px] leading-snug text-ink sm:text-[22px]'

/** The line over a product's name: its number, and who it is for. */
function Kicker({ n, who, lang, note }: { n: number; who: Who[]; lang: Lang; note?: Bi }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="font-mono text-[12px] font-bold tracking-[0.12em] text-brand">0{n}</span>
      <span aria-hidden className="h-px w-8 bg-line-strong" />
      <span className="flex flex-wrap gap-1.5" data-testid="platform-module-who">
        {who.map((w) => (
          <span key={w} className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-[3px] text-[12px] font-semibold text-body-2 ring-1 ring-black/5">
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: WHO[w].color }} />{pick(WHO[w].label, lang)}
          </span>
        ))}
      </span>
      {note && <span className="rounded-full border border-line-divider bg-white px-2.5 py-[2px] text-[12px] text-body-2">{pick(note, lang)}</span>}
    </div>
  )
}

/** How one work order moves — the module's own steps, as a list (not a picture of a screen). */
function StepsCard({ steps, color, lang }: { steps: Step[]; color: string; lang: Lang }) {
  return (
    <div className="rounded-[20px] bg-white/95 p-4 shadow-[0_30px_60px_-30px_rgba(27,27,60,0.55)] ring-1 ring-black/5 backdrop-blur sm:p-5">
      <div className="font-mono text-[10.5px] font-bold uppercase tracking-[0.12em] text-body-3">{lang === 'zh' ? '一张工单怎么走' : 'How one work order moves'}</div>
      <ol className="mt-3 grid gap-3">
        {steps.map((s, i) => (
          <li key={s.h.en} className="flex items-start gap-3">
            <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full font-mono text-[11px] font-bold text-white" style={{ background: color }}>{i + 1}</span>
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold leading-tight text-ink">{pick(s.h, lang)}</span>
              <span className="mt-0.5 block text-[12.5px] leading-snug text-body-2">{pick(s.p, lang)}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

/** What the keyless guideline endpoint answers for an increase taking effect on 2027-03-01 (fields as returned; the legal boundary text is left out). */
function ApiAnswer({ lang }: { lang: Lang }) {
  const zh = lang === 'zh'
  return (
    <div className="overflow-hidden rounded-[18px] bg-[#0B1020] shadow-[0_30px_60px_-28px_rgba(0,0,0,0.8)] ring-1 ring-white/15" data-testid="platform-api-answer">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-2.5">
        <code className="min-w-0 truncate font-mono text-[11.5px] font-bold" style={{ color: '#7DD3FC' }}>GET /api/v1/guideline?effective=2027-03-01</code>
        <span className="flex-none rounded-full bg-emerald-400/15 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-300">200</span>
      </div>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[12px] leading-[1.65]" style={{ color: '#E2E8F0' }}>{`{
  "province": "ON",
  "year": 2027,
  "pct": 1.9,
  "cap": 2.5,
  "n1_deadline": "2026-12-01",
  "notice_days": 90
}`}</pre>
      <div className="border-t border-white/10 px-4 py-2 text-[11.5px]" style={{ color: '#94A3B8' }}>{zh ? '真实返回 · 节选' : 'A real answer · excerpt'}</div>
    </div>
  )
}

const JUMP = 'flex min-h-[40px] items-center rounded-full border border-line-divider bg-white px-4 text-[13.5px] font-semibold text-ink transition hover:border-brand hover:text-brand'

/** The sentences that start a module in the AI conversation: each one a link into that role's AI Agent page, sent on arrival. */
function ModuleAsks({ asks, lang, dark = false, tight = false }: { asks: ModuleAsk[]; lang: Lang; dark?: boolean; /** sits right under the 「对话里能办」 line */ tight?: boolean }) {
  if (!asks.length) return null
  const zh = lang === 'zh'
  return (
    <div className={tight ? 'mt-3' : 'mt-5'} data-testid="platform-module-asks">
      <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: dark ? '#93C5FD' : '#0E7FAE' }}>
        <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /></svg>
        {zh ? '也可以直接跟 AI 助理说' : 'Or just tell the AI Agent'}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {asks.map((a) => {
          const said = pick(a.ask, lang)
          return (
            <Link
              key={a.role + a.ask.en}
              href={assistantPromptHref(a.role, said)}
              aria-label={zh ? `以${ROLE_LABEL[a.role].zh}身份问 AI 助理：${said}` : `Ask the AI Agent as a${a.role === 'agent' ? 'n' : ''} ${ROLE_LABEL[a.role].en.toLowerCase()}: ${said}`}
              data-testid="platform-module-ask"
              data-role={a.role}
              className={`group inline-flex min-h-[44px] max-w-full items-center gap-2 rounded-2xl border px-3.5 py-2 text-left text-[13.5px] leading-snug transition sm:min-h-[40px] ${dark ? 'border-white/20 bg-white/5 text-white hover:border-white/60' : 'border-line-divider bg-[#F8FAFC] text-ink hover:border-brand hover:bg-white'}`}
            >
              <span className="inline-flex flex-none items-center gap-1.5 text-[12px]" style={{ color: dark ? '#CBD5E1' : undefined }}>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: WHO[a.role].color }} />
                <span className={dark ? '' : 'text-body-2'}>{pick(ROLE_LABEL[a.role], lang)}</span>
              </span>
              <span className="min-w-0">{zh ? `「${said}」` : `“${said}”`}</span>
              <span aria-hidden className={`flex-none transition group-hover:translate-x-0.5 ${dark ? 'text-white/70' : 'text-brand'}`}>→</span>
            </Link>
          )
        })}
      </div>
    </div>
  )
}

export default function PlatformPage() {
  const { lang, t } = useT()
  const zh = lang === 'zh'
  const products = [...HEADER_PRODUCTS, ...PRODUCT_PAGE_MODULES]
  const cards = products.filter((m) => m.href !== '/stayloop-api')
  const api = MODULE['/stayloop-api']
  const apiArt = ART['/stayloop-api']
  // the ring at the top: the AI Agent, then the modules in the list's order
  const orbit: OrbitItem[] = [
    { id: AGENT.id, img: AGENT.img, alt: pick(AGENT.alt, lang), name: pick(AGENT.name, lang), line: pick(AGENT.tagline, lang), color: '#00ACE4' },
    ...products.map((m) => ({ id: MODULE[m.href].id, img: ART[m.href].img, alt: pick(ART[m.href].alt, lang), name: t(m.key), line: m.desc[lang], color: m.href === '/stayloop-api' ? '#93C5FD' : MODULE[m.href].color })),
  ]
  return (
    <div style={{ background: '#FFFFFF' }} className="overflow-x-clip text-body">
      <Header variant="transparent" />

      {/* ================= HERO: the headline, the ask bar, the products turning in 3D ================= */}
      <section style={{ background: 'linear-gradient(180deg,#E9F5FD 0%,#FFFFFF 100%)' }}>
        <div className="mx-auto max-w-[1320px] px-6 pb-10 pt-12 text-center sm:px-8 sm:pb-16 sm:pt-16 lg:px-12">
          <div className="font-mono text-[11px] font-bold uppercase tracking-eyebrowLg text-brand">{zh ? '产品' : 'Product'}</div>
          <h1 className="sl-type-head mx-auto mt-3 max-w-[980px] text-[clamp(28px,7.4vw,36px)] leading-[1.12] text-ink sm:text-[48px] lg:text-[58px]">
            {zh
              ? <>一个 <em className="not-italic" style={{ color: '#00ACE4' }}>AI 助理</em>，{Z}八个产品，{Z}一条流程</>
              : <>One <em className="not-italic" style={{ color: '#00ACE4' }}>AI Agent</em>, eight products, one flow</>}
          </h1>
          <p className="sl-type-text mx-auto mt-4 max-w-[720px] text-[16px] leading-[1.6] text-body-3 sm:mt-5 sm:text-[20px]">
            {zh
              ? '申请、签约、记租金、报修、续约，每一步都有对应的产品，也都能在对话里开口。要对外发出的事，先等你批准。'
              : 'Applying, signing, recording rent, repairs, renewal: each step has its product, and each can start with a sentence. Anything that reaches another person waits for your approval.'}
          </p>
          {/* one line into the person's own AI Agent — the page has no conversation of its own */}
          <div id="ask" className="mx-auto mt-7 max-w-[760px] scroll-mt-24 text-left sm:mt-9" data-testid="platform-ask">
            <AskBar zh={zh} testId="platform-ask-bar" />
            <p className="mt-2.5 px-1 text-center text-[13px] leading-relaxed text-body-3">
              {zh
                ? '一句话发到你的 AI 助理，在那里接着办。不用登录就能问；登录后它记得你。'
                : 'One sentence goes to your AI Agent, and the work continues there. No account needed to ask; signed in, it remembers you.'}
            </p>
          </div>
          <div className="mt-10 sm:mt-14">
            <ProductOrbit items={orbit} zh={zh} />
          </div>
          {/* the page's own map: every block below is one tap away */}
          <nav className="mt-6 flex flex-wrap justify-center gap-2 sm:mt-8" aria-label={zh ? '本页内容' : 'On this page'} data-testid="platform-jump">
            <a href={`#${AGENT.id}`} className={JUMP}>{pick(AGENT.name, lang)}</a>
            {products.map((m) => <a key={m.href} href={`#${MODULE[m.href].id}`} className={JUMP}>{t(m.key)}</a>)}
            <a href="#lifecycle" className={JUMP}>{zh ? '整条流程' : 'The whole flow'}</a>
          </nav>
        </div>
      </section>

      {/* ================= 01 · THE AI AGENT ================= */}
      {/* Not a module of the list (it is the thing the modules are reached through) — the first product all the same. */}
      <section id={AGENT.id} className="scroll-mt-20" style={{ background: '#F3F8FC' }} data-testid="platform-agent">
        <div className={BAND}>
          <div className="sl-reveal min-w-0 lg:order-2">
            <ProductStage img={AGENT.img} alt={pick(AGENT.alt, lang)} chip={pick(AGENT.chip, lang)} zh={zh} front={<div className="max-sm:hidden"><ApprovalSample zh={zh} /></div>} frontWidth="sm:w-[58%]" frontZoom={0.74} testId="platform-stage" />
          </div>
          <div className="sl-reveal min-w-0">
            <Kicker n={1} who={['tenant', 'landlord', 'agent']} lang={lang} />
            <h2 className={NAME}>{pick(AGENT.name, lang)}</h2>
            <p className={TAGLINE}>{pick(AGENT.tagline, lang)}</p>
            <p className={`mt-3 max-w-[560px] ${LEAD}`}>{pick(AGENT.lead, lang)}</p>
            <ul className="mt-6 grid max-w-[560px] gap-3">
              {AGENT.points.map((x) => (
                <li key={x.en} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-ink"><Check color="#00ACE4" /><span className="min-w-0">{pick(x, lang)}</span></li>
              ))}
            </ul>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              {/* what that conversation can finish, card by card, is a page of its own (2026-12-11) */}
              <Link href="/ai" className="sl-btn-primary min-h-[44px] !px-6 !py-0 !text-[15px]" data-testid="platform-to-ai">{zh ? 'AI 助理能做什么' : 'What the AI Agent does'}<span aria-hidden>→</span></Link>
              <a href="#ask" className="sl-btn-secondary min-h-[44px] !px-6 !py-0 !text-[15px]">{zh ? '现在问它一句' : 'Ask it something now'}</a>
            </div>
          </div>
        </div>
      </section>

      {/* ================= 02–07 · 房源, 租客筛查, THE MODULES ================= */}
      {/* One block per module of the product list (lib/nav/siteNav.ts) — the same names the footer's 产品 column uses. */}
      <div data-testid="platform-modules">
        {cards.map((m, i) => {
          const d = MODULE[m.href]
          const art = ART[m.href]
          const flip = i % 2 === 1
          return (
            <article key={m.href} id={d.id} className="scroll-mt-20" style={{ background: i % 2 === 0 ? '#FFFFFF' : '#F3F8FC' }} data-testid="platform-module-card">
              <div className={BAND}>
                <div className={`sl-reveal min-w-0 ${flip ? 'lg:order-2' : ''}`}>
                  <ProductStage
                    img={art.img}
                    alt={pick(art.alt, lang)}
                    chip={pick(art.chip, lang)}
                    zh={zh}
                    scenes={art.scenes}
                    side={art.side}
                    glow={d.color}
                    front={art.steps ? <StepsCard steps={art.steps} color={d.color} lang={lang} /> : art.card ? <ListingSample zh={zh} /> : undefined}
                    frontWidth={art.card ? 'sm:w-[46%]' : undefined}
                    testId="platform-stage"
                  />
                </div>
                <div className="sl-reveal min-w-0">
                  <Kicker n={i + 2} who={d.who} lang={lang} note={d.note} />
                  <h2 className={NAME}>{t(m.key)}</h2>
                  <p className={TAGLINE}>{m.desc[lang]}</p>
                  <p className={`mt-3 max-w-[560px] ${LEAD}`}>{pick(art.lead, lang)}</p>
                  <ul className="mt-6 grid max-w-[560px] gap-3">
                    {d.points.map((x) => (
                      <li key={x.en} className="flex items-start gap-2.5 text-[15px] leading-relaxed text-ink"><Check color={d.color} /><span className="min-w-0">{pick(x, lang)}</span></li>
                    ))}
                  </ul>
                  {/* what the conversation finishes of this module, named exactly (lib/agent/inChatIndex.ts) */}
                  <InChatLine items={inChatOnPage(m.href)} zh={zh} className="mt-6 max-w-[560px]" testid="platform-module-inchat" />
                  <ModuleAsks asks={HEADER_ASKS[m.href] ?? moduleInChat(m.href)?.asks ?? []} lang={lang} tight={inChatOnPage(m.href).length > 0} />
                  <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
                    <Link href={m.href} className="sl-btn-primary min-h-[44px] !px-6 !py-0 !text-[15px]" data-testid="platform-module">{pick(d.cta, lang)}<span aria-hidden>→</span></Link>
                    {d.more && <Link href={d.more.href} className="text-[14.5px] font-semibold text-brand underline-offset-2 hover:underline">{pick(d.more.t, lang)} →</Link>}
                  </div>
                </div>
              </div>
            </article>
          )
        })}
      </div>

      {/* ================= 08 · THE API ================= */}
      <section id="api" className="scroll-mt-20 text-white" style={{ background: 'linear-gradient(135deg,#0B0B1E 0%,#1B1B3C 55%,#12304A 100%)' }} data-testid="platform-api">
        <div className={BAND}>
          <div className="sl-reveal min-w-0 lg:order-2">
            <ProductStage img={apiArt.img} alt={pick(apiArt.alt, lang)} chip={pick(apiArt.chip, lang)} zh={zh} glow="#38BDF8" front={<ApiAnswer lang={lang} />} testId="platform-stage" />
          </div>
          <div className="sl-reveal min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-[12px] font-bold uppercase tracking-[0.12em]" style={{ color: '#93C5FD' }}>
              <span>08</span><span aria-hidden className="h-px w-8 bg-white/30" /><span>{zh ? '给开发者与合作方' : 'For developers and partners'}</span>
            </div>
            <h2 className="sl-type-head mt-3 text-[32px] leading-[1.12] sm:text-[44px]">Stayloop API</h2>
            <p className="sl-type-head mt-3 text-[18px] leading-snug sm:text-[22px]" style={{ color: '#E2E8F0' }}>{api && PRODUCT_PAGE_MODULES.find((m) => m.href === '/stayloop-api')!.desc[lang]}</p>
            <p className="mt-3 max-w-[560px] text-[15.5px] leading-[1.7]" style={{ color: '#CBD5E1' }}>
              {zh
                ? '全流程里用到的规则与事实，分三档开放给物业系统、租赁平台和 AI 客户端：规则与日期算术可以直接调用；核验结论由申请人主动出示，合作方只拿到结论，每次调用留痕并通知申请人；合作方发起筛查暂不开放。'
                : 'The rules and facts used across the lifecycle, opened in three tiers to property systems, rental platforms and AI clients: rules and date arithmetic can be called directly; verification is presented by the applicant, the partner receives conclusions only, and every call is audited and the applicant told; partner-initiated screening is not open yet.'}
            </p>
            <ModuleAsks asks={moduleInChat('/stayloop-api')?.asks ?? []} lang={lang} dark />
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/stayloop-api" className="sl-btn-primary min-h-[44px] !px-6 !py-0 !text-[15px]" data-testid="platform-module">{pick(api.cta, lang)}<span aria-hidden>→</span></Link>
              <Link href="/stayloop-api/docs" className="inline-flex min-h-[44px] items-center justify-center rounded-full border border-white/30 px-6 text-[15px] font-semibold text-white transition hover:border-white">{zh ? '接口文档' : 'API docs'}</Link>
            </div>
          </div>
        </div>
        <div className="mx-auto max-w-[1180px] px-5 pb-16 sm:px-7 sm:pb-24">
          <div className="grid gap-4 md:grid-cols-3">
            {API_POINTS.map((a) => (
              <div key={a.code} className="rounded-2xl border border-white/15 bg-white/5 p-5 backdrop-blur">
                <code className="break-words font-mono text-[12.5px] font-bold" style={{ color: '#7DD3FC' }}>{a.code}</code>
                <p className="mt-2 text-[13.5px] leading-relaxed" style={{ color: '#E2E8F0' }}>{pick(a.t, lang)}</p>
              </div>
            ))}
          </div>
          {/* the API is how OTHER AI conversations call Stayloop: one MCP address */}
          <div className="mt-4 rounded-2xl border border-white/15 bg-white/5 p-5 backdrop-blur" data-testid="platform-api-mcp">
            <div className="text-[14px] font-semibold text-white">{zh ? '在你自己的 AI 对话里调用' : 'Call it from your own AI conversation'}</div>
            <p className="mt-1.5 max-w-[860px] text-[13.5px] leading-relaxed" style={{ color: '#CBD5E1' }}>
              {zh
                ? '第一档的工具同时是一个 MCP 端点。Claude、Claude Code、Cursor 这类支持 MCP 的 AI 客户端填下面这个地址，就能在它们的对话里查规则、算日期、查租金基准，不用密钥。'
                : 'The tier-1 tools are also an MCP endpoint. Add the address below to an AI client that speaks MCP — Claude, Claude Code, Cursor — and its conversation can look up the rules, do the date arithmetic and read the rent benchmarks, with no key.'}
            </p>
            <code className="mt-3 inline-block max-w-full break-all rounded-lg bg-black/30 px-3 py-1.5 font-mono text-[12.5px]" style={{ color: '#7DD3FC' }}>https://www.stayloop.ai/api/mcp</code>
          </div>
        </div>
      </section>

      {/* ================= THE WHOLE FLOW ================= */}
      <section id="lifecycle" className="scroll-mt-20 bg-white">
        <div className="mx-auto max-w-[1180px] px-5 py-16 sm:px-7 sm:py-28">
          <div className="sl-reveal mx-auto max-w-[760px] text-center">
            <div className="text-[14px] font-semibold text-brand">{zh ? '整条流程' : 'The whole flow'}</div>
            <h2 className={`mt-2 ${H2}`}>{zh ? `八个产品，${Z}接成一条流程` : 'Eight products, joined into one flow'}</h2>
            <p className={`mx-auto mt-4 max-w-[680px] ${LEAD}`}>
              {zh
                ? '三个阶段不是三个产品：同一个房源、同一位申请人、同一份租约在每个阶段接力，你的 AI 助理在每个节点先动，会对外产生影响的事一律先变成等你批准的卡片。'
                : 'Three stages, not three products: the same listing, applicant and lease hand off across every stage; your AI Agent moves first at each step, and anything that reaches another person becomes a card waiting for your approval.'}
            </p>
          </div>

          {/* rail */}
          <div className="relative mt-12 sm:mt-16">
            <div className="absolute left-0 right-0 top-[22px] hidden h-[2px] md:block" style={{ background: 'linear-gradient(90deg,#00ACE4 0%,#7C3AED 50%,#047857 100%)', opacity: 0.35 }} aria-hidden />
            <div className="grid gap-6 md:grid-cols-3">
              {STAGES.map((st, i) => (
                <div key={st.key} className="sl-reveal relative flex flex-col">
                  <div className="flex items-center gap-3">
                    <span className="relative z-10 flex h-11 w-11 flex-none items-center justify-center rounded-full font-mono text-[14px] font-bold text-white shadow-[0_10px_24px_-10px_rgba(0,172,228,0.9)]" style={{ background: '#00ACE4' }}>{i + 1}</span>
                    <span className="bg-white pr-3 font-mono text-[10.5px] font-bold uppercase tracking-eyebrowLg text-body-3">{eyebrowFor(st.eyebrow, lang)}</span>
                  </div>
                  <div className="mt-4 flex-1 rounded-[24px] p-6 shadow-[0_24px_60px_-40px_rgba(27,27,60,0.45)] ring-1 ring-black/5 sm:p-7" style={{ background: 'linear-gradient(170deg,#F3F8FC 0%,#FFFFFF 70%)' }}>
                    <div className="sl-type-head text-[22px] text-ink">{pick(st.title, lang)}</div>
                    <p className="mt-1.5 text-[14px] leading-relaxed text-body-2">{pick(st.lead, lang)}</p>
                    <ul className="mt-4 space-y-2.5 text-[14px] [text-wrap:pretty]">
                      {st.caps.map((c) => (
                        <li key={c.t.en} className="flex items-start gap-2">
                          <span className="mt-[8px] h-1.5 w-1.5 flex-none rounded-full" style={{ background: c.status ? '#CBD5E1' : '#00ACE4' }} />
                          <span className="min-w-0 break-keep [overflow-wrap:anywhere] [text-wrap:pretty]">
                            {c.status ? <span className="text-body-2">{pick(c.t, lang)}</span> : <Link href={c.href} className="text-ink underline-offset-2 hover:text-brand hover:underline">{pick(c.t, lang)}</Link>}
                            <StatusTag s={c.status} lang={lang} />
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-6 text-center text-[13px] text-body-3">
            {zh ? '规则全文见 ' : 'Full rules: '}
            <Link href="/rules" className="underline">/rules</Link>
          </p>
        </div>
      </section>

      {/* ================= WHAT RUNS THROUGH ALL OF IT ================= */}
      <section style={{ background: '#1B1B3C' }} className="text-white">
        <div className="mx-auto max-w-[1180px] px-5 py-16 sm:px-7 sm:py-24">
          <h2 className="sl-reveal sl-type-head max-w-[760px] text-[28px] leading-[1.18] sm:text-[40px]">{zh ? `贯穿每个产品的${Z}三件事` : 'Three things that run through every product'}</h2>
          <div className="mt-10 grid gap-8 md:grid-cols-3 md:gap-10">
            {THROUGH.map((b, i) => (
              <div key={b.h.en} className="sl-reveal border-t border-white/20 pt-6">
                <div className="sl-type-num font-mono text-[13px] font-bold" style={{ color: '#7DD3FC' }}>0{i + 1}</div>
                <div className="sl-type-head mt-2 text-[22px]">{pick(b.h, lang)}</div>
                <p className="mt-3 text-[15px] leading-[1.7]" style={{ color: '#CBD5E1' }}>{pick(b.p, lang)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ================= THE FOUR DOORS ================= */}
      <section style={{ background: '#F3F8FC' }}>
        <div className="mx-auto max-w-[1180px] px-5 py-16 sm:px-7 sm:py-28">
          <div className="sl-reveal mx-auto max-w-[760px] text-center">
            <h2 className={H2}>{zh ? `从任何一个身份进来，${Z}都在同一条流程里` : 'Come in as anyone — it is the same flow'}</h2>
          </div>
          <div className="mt-10 grid grid-cols-2 gap-3 sm:mt-14 sm:gap-5 lg:grid-cols-4">
            {DOORS.map((r) => (
              <Link key={r.href} href={r.href} className="sl-reveal group relative block overflow-hidden rounded-[20px] shadow-[0_24px_60px_-36px_rgba(27,27,60,0.6)] ring-1 ring-black/5 sm:rounded-[28px]" data-testid="platform-door">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={r.img} alt={pick(r.alt, lang)} width={960} height={640} loading="lazy" decoding="async" className="block aspect-[4/5] w-full object-cover transition duration-700 group-hover:scale-[1.06]" />
                <span className="absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 px-4 pb-4 pt-14 text-white sm:px-5 sm:pb-5" style={{ background: 'linear-gradient(180deg,rgba(11,11,30,0) 0%,rgba(11,11,30,0.8) 100%)' }}>
                  <span className="flex min-w-0 items-center gap-2 text-[16px] font-semibold sm:text-[19px]">
                    <span aria-hidden className="h-2.5 w-2.5 flex-none rounded-full ring-2 ring-white/70" style={{ background: WHO[r.who].color }} />
                    {pick(r.label, lang)}
                  </span>
                  <span aria-hidden className="flex-none text-[18px] transition group-hover:translate-x-1">→</span>
                </span>
              </Link>
            ))}
          </div>
          {/* not products: what things cost, what is free to use, the rules everything cites */}
          <div className="mt-10 flex flex-wrap items-center justify-center gap-2 sm:mt-14" data-testid="platform-resources">
            {RESOURCE_NAV.map((r) => (
              <Link key={r.href} href={r.href} className={JUMP}>
                {t(r.key)}
                {r.tag === 'demo' && <span className="ml-2 rounded-full border border-amber-300 px-1.5 py-px font-mono text-[9.5px] font-bold uppercase tracking-wider text-amber-700">{zh ? '示范' : 'demo'}</span>}
              </Link>
            ))}
          </div>
        </div>
      </section>
      <Footer />
    </div>
  )
}
