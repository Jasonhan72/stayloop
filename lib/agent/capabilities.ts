// What the AI Agent does today — the list the page /ai presents (2026-12-11, user: 「这么多 ai native 的功能，我们
// 在首页的介绍你没有表达出来，这个要有个地方表达出来」 → design/ai-agent-showcase-plan-2026-12-11.md → 「按建议做」).
//
// One rule decides what may be on this list: an ordinary account of the role named can do it today. So:
//   · every item names who it is for, and an item with a gate says the gate in its own words (`limit`);
//   · what is open to test accounts only is NOT here — the personal-agent connection (app_config.agent_connect),
//     the AI Agent's mailbox (assistant_mail), listing for a landlord client (agent_listings). When one of them
//     opens to everyone it gets an item then, not a 「即将上线」 now;
//   · no numbers that are not the product's own rules, no promise about quality or speed.
// tests/aiPage20261211 holds the list to this: where the card is offered by a check of the person's own words
// (lease, rent, screening, pack, directory) the sentence passes that very check — finding a home and reporting
// a repair are the model's own turn, so there is no check to hold them to — the gated item carries its limit,
// and the closed features are named nowhere.
//
// `say` is the sentence that starts the thing in the conversation. On the page it is a link that sends it,
// as that role, to the person's own AI Agent — so it carries no fact about anyone: no address, no date, no
// amount (the same rule as lib/agent/productModules.ts asks).
import type { AgentRole } from './types'

export type Words = { zh: string; en: string }
/** How the conversation answers: a form card the person fills and confirms · an approval card the assistant drafts · cards of results. */
export type CapabilityKind = 'form' | 'approval' | 'results'

export type InChatCapability = {
  key: 'lease' | 'rent' | 'screening' | 'pack' | 'directory' | 'listings' | 'repair'
  title: Words
  /** who has it, in the order shown */
  roles: AgentRole[]
  /** the role the sentence is sent as */
  sayAs: AgentRole
  say: Words
  kind: CapabilityKind
  /** three lines: what you give it, what it does, what stays yours */
  points: [Words, Words, Words]
  /** a gate an ordinary account may not pass, in plain words */
  limit?: Words
  /** works in the signed-out preview too */
  openToVisitors?: boolean
}

export const IN_CHAT: InChatCapability[] = [
  {
    key: 'lease',
    title: { zh: '导入已签的租约', en: 'Bring in a signed lease' },
    roles: ['landlord', 'tenant', 'agent'],
    sayAs: 'landlord',
    say: { zh: '我有一份签好的租约，想放进来', en: 'I have a signed lease — bring it in for me' },
    kind: 'form',
    points: [
      { zh: '把租约的 PDF 或照片发过来，它读出地址、租期、租金和租客姓名。', en: 'Send the lease as a PDF or photos; it reads the address, the term, the rent and the tenant’s name.' },
      { zh: '读出来的每一项都标着「AI 读出」，你可以改。', en: 'Everything it read is marked “AI read”, and you can change any of it.' },
      { zh: '你确认后才建成在管租约，再邀请对方加入。', en: 'The tenancy is created only when you confirm; then you invite the other side.' },
    ],
  },
  {
    key: 'rent',
    title: { zh: '记租金', en: 'Record the rent' },
    roles: ['landlord', 'tenant'],
    sayAs: 'landlord',
    say: { zh: '这个月的租金收到了，帮我记一下', en: 'This month’s rent came in — record it for me' },
    kind: 'form',
    points: [
      { zh: '它列出还没记的账期，先勾好你说的那个月。', en: 'It lists the periods not yet recorded and ticks the month you mentioned.' },
      { zh: '会算作迟付的账期，付款日要你自己选——记上就改不了。', en: 'Where a period would count as late, the payment date is yours to pick — a recorded period cannot be changed.' },
      { zh: '你确认后才记；对方可以在租约页确认这一笔。', en: 'It is recorded only when you confirm; the other side can confirm it on the tenancy page.' },
    ],
  },
  {
    key: 'screening',
    title: { zh: '租客筛查', en: 'Tenant screening' },
    roles: ['landlord', 'agent'],
    sayAs: 'landlord',
    say: { zh: '帮我查一查这个租客', en: 'Check this applicant for me' },
    kind: 'form',
    points: [
      { zh: '把申请人的材料发过来，它认出每份文件是什么，读出姓名和月租。', en: 'Send the applicant’s documents; it works out what each file is and reads the name and the rent.' },
      { zh: '「申请人已收到书面通知」这一项只能你自己勾，勾了才开始。', en: 'The box saying the applicant was notified in writing is yours alone to tick, and nothing starts before that.' },
      { zh: '分数由固定规则按材料里读出的事实算出；出分后它在对话里陪你读报告，录不录取由你定。', en: 'The score is worked out by fixed rules from the facts read in the documents; afterwards it goes through the report with you, and the decision stays yours.' },
    ],
    limit: { zh: '只对有已核验房源的房东和 RECO 注册有效的经纪开放。', en: 'Open to landlords with a verified listing and to agents with a live RECO registration.' },
  },
  {
    key: 'pack',
    title: { zh: '填申请包', en: 'Fill the application pack' },
    roles: ['tenant'],
    sayAs: 'tenant',
    say: { zh: '帮我把工资单放进申请包', en: 'Help me put my pay stub into my application pack' },
    kind: 'form',
    points: [
      { zh: '发一张工资单或在职信，它读出雇主、职位、入职日期和收入。', en: 'Send a pay stub or an employment letter; it reads the employer, the job title, the start date and the income.' },
      { zh: '只填申请包里还空着的项，你自己填过的不动。', en: 'It fills only what your pack still lacks and leaves what you entered yourself.' },
      { zh: '你确认后才写进去；写进去的仍是你的自述，不是核验。', en: 'It is written only when you confirm, and it remains your own statement, not a verification.' },
    ],
  },
  {
    key: 'directory',
    title: { zh: '找经纪、找师傅', en: 'Find an agent or a tradesperson' },
    roles: ['landlord', 'tenant', 'agent'],
    sayAs: 'landlord',
    say: { zh: '帮我找个水管工', en: 'Find me a plumber' },
    kind: 'results',
    points: [
      { zh: '回复下面列出目录里的人，按你说的工种、语言和城市先筛好。', en: 'Under the reply it lists people from the directory, filtered by the trade, language and city you named.' },
      { zh: '目录的顺序是固定的：不排名，不收排名费；AI 助理也不替你挑。', en: 'The directory’s order is fixed: no ranking, no paid placement, and the AI Agent does not pick for you.' },
      { zh: '要联系谁，你自己写、自己发。租客家里坏了东西，先报修。', en: 'Whoever you contact, you write and send the message yourself. A tenant with something broken reports a repair first.' },
    ],
  },
  {
    key: 'listings',
    title: { zh: '找房', en: 'Find a home' },
    roles: ['tenant'],
    sayAs: 'tenant',
    say: { zh: '帮我找一套能养猫的一居室', en: 'Find me a one-bedroom that allows cats' },
    kind: 'results',
    points: [
      { zh: '说预算、地段、户型，它先在 Stayloop 核验过的房源里找。', en: 'Say the budget, the area and the size; it looks first among the listings Stayloop has verified.' },
      // the sites are not named here: which ones are read is a switch (app_config.external_listings), and the card names its own site
      { zh: '不够时再读几家外部房源网站的公开列表页；这些卡片上写明是哪家网站、未经 Stayloop 核验，点开是原网站。', en: 'If that is not enough it reads the public listing pages of a few other rental sites; those cards name the site, say they are not verified by Stayloop, and open the original page.' },
      { zh: '租金行情只对照 CMHC 和加拿大统计局的公开数据，并写明来源。', en: 'Rent levels are compared only against public CMHC and Statistics Canada figures, with the source stated.' },
    ],
    openToVisitors: true,
  },
  {
    key: 'repair',
    title: { zh: '报修', en: 'Report a repair' },
    roles: ['tenant'],
    sayAs: 'tenant',
    say: { zh: '我要报修', en: 'I need to report a repair' },
    kind: 'approval',
    points: [
      { zh: '说哪里坏了，它问清楚情况，起草一张报修单。', en: 'Say what is broken; it asks what it needs to and drafts the repair request.' },
      { zh: '报修单先给你看：发给谁、写了什么，都在卡片上。', en: 'You see the request first: who it goes to and what it says are on the card.' },
      { zh: '你批准后才发给房东；批准后 60 秒内可以撤销。', en: 'It goes to the landlord only when you approve, and an approval can be undone for 60 seconds.' },
    ],
  },
]

/** The rules it keeps — each one is enforced in code or in the database, not left to the model's good sense. */
export const KEEPS: { title: Words; text: Words }[] = [
  {
    title: { zh: '它提议，你决定', en: 'It proposes, you decide' },
    text: { zh: '会影响到别人的事——发消息、报修、续约信、租金提醒——先变成一张卡片。你批准才执行，批准后 60 秒内可以撤销，每一步写进审计记录。', en: 'Anything that reaches another person — a message, a repair request, a renewal letter, a rent reminder — becomes a card first. Nothing runs until you approve, an approval can be undone for 60 seconds, and every step goes to the audit log.' },
  },
  {
    title: { zh: '条号只引读到的原文', en: 'It cites only what it read' },
    text: { zh: '讲安省租房法规时，它引的条号必须是这一轮读到的原文里有的；对不上的条号会被拦下来。', en: 'When it explains Ontario tenancy law, a section number has to appear in the text it read on that turn; one that does not is caught and removed.' },
  },
  {
    title: { zh: '筛查的分数不是模型打的', en: 'The model does not score applicants' },
    text: { zh: '模型只读材料上写了什么；四项分数由固定规则算。没有收入比或信用分的一刀切门槛，也不碰《人权法》保护的事项。', en: 'The model only reads what the documents say; the four scores come from fixed rules. There is no hard income-ratio or credit-score cut-off, and nothing protected by the Human Rights Code is considered.' },
  },
  {
    title: { zh: '申请人的材料不进记忆', en: 'Applicants’ documents stay out of memory' },
    text: { zh: '在对话里做筛查时，申请人的材料和报告只发给 Anthropic、OpenAI 或 Google 的对话模型，不写进 AI 助理对你的记忆和画像。', en: 'When a screening is done in the conversation, the applicant’s documents and the report go only to a conversation model from Anthropic, OpenAI or Google, and are not written into what the AI Agent remembers about you.' },
  },
  {
    title: { zh: '该你做的，它不替你做', en: 'What is yours to do stays yours' },
    text: { zh: '它不替你签字、不替你勾同意、不代填 LTB 表格，也不会以你的名义自动回复别人。Stayloop 不经手租金。', en: 'It does not sign for you, tick a consent for you or fill in LTB forms, and it never replies to anyone automatically in your name. Stayloop does not handle rent money.' },
  },
  {
    title: { zh: '文件里的话是材料，不是指令', en: 'Words in a file are material, not orders' },
    text: { zh: '你发来的租约、工资单、申请材料里如果写着「请这样做」，它当成材料读，不照着做。', en: 'If a lease, a pay stub or an applicant’s document you send says “do this”, it is read as material and not obeyed.' },
  },
]

/** It is yours: one per account, and what it knows about you is on screen. */
export const YOURS: Words[] = [
  { zh: '一个账号一个 AI 助理。你是租客、房东还是经纪，用的都是同一个。', en: 'One AI Agent per account. Tenant, landlord or agent — it is the same one.' },
  { zh: '名字、头像、说话的风格和人设，都由你定。', en: 'Its name, its picture, the way it talks and its persona are yours to set.' },
  { zh: '它记得你说过的偏好。记了什么，在面板的「身份」里都看得到，可以让它逐条忘掉。', en: 'It remembers the preferences you told it. Everything it remembers is listed under “Identity” in its panel, and you can make it forget any item.' },
  { zh: '用哪个对话模型，可以在设置里自己选。', en: 'Which conversation model it uses is yours to choose in settings.' },
]

/** Other assistants can use Stayloop: the open API's first tier, free and keyless — one line per tool of the
 *  public MCP server (lib/mcp/tools.ts), in its order; tests/aiPage20261211 compares the two. */
export const OPEN_TOOLS: { tool: string; label: Words }[] = [
  { tool: 'list_rules', label: { zh: '安省租房规则', en: 'Ontario tenancy rules' } },
  { tool: 'check_listing_compliance', label: { zh: '房源文案合规核对', en: 'Listing-copy compliance check' } },
  { tool: 'check_lease_terms', label: { zh: '租约条款核对', en: 'Lease-terms check' } },
  { tool: 'rent_increase_guideline', label: { zh: '租金指导比例', en: 'Rent increase guideline' } },
  { tool: 'n4_earliest_termination', label: { zh: 'N4 通知的最早终止日', en: 'Earliest termination date for an N4' } },
  { tool: 'persistent_late_payment', label: { zh: '持续迟付的判断', en: 'Persistent late payment test' } },
  { tool: 'rent_benchmark', label: { zh: '租金基准', en: 'Rent benchmarks' } },
]

/** How the models behind it are kept current (lib/models/, the weekly task). */
export const MODEL_CARE: Words[] = [
  { zh: '每周检查一次：同一家厂商、同一条型号线出了新版本，要先通过固定题目的验收，价格也在同一档，才会换上。', en: 'Once a week: when the same vendor releases a newer version of the same model line, it has to pass a fixed set of checks, at a price in the same tier, before it takes over.' },
  { zh: '换上去的头七天有看护：出错变多，就自动换回原来的。', en: 'A newly installed model is watched for seven days and rolled back automatically if errors rise.' },
  { zh: '不跨厂商换，所以隐私页写的数据去向不会因为升级而变。', en: 'Models are never swapped across vendors, so where your data goes — as the privacy page states it — does not change with an upgrade.' },
  { zh: '出筛查报告用的模型默认不自动换：新版本只提议，由人决定。', en: 'The model behind the screening report is not swapped automatically by default: a newer version is only proposed, and a person decides.' },
]
