# 每一轮的记录

最新的在最上面。每段：做了什么、为什么、查了什么资料、验证到哪一步、没验证的、版本号、自评。

## 第 1 轮 · 2026-12-30 · 产品页重做（ship197 `938c9533`，ship198 `84b65764`）

**做了什么**：`/platform` 整页重做（用户：「产品这个菜单的页面，需要重做…要带图片，可以和首页一样的 3d 动画图…每个主要产品都要有介绍，也要有入口…所有的 UI/UX 都需要重新设计制作，现在的太简单。要和首页类似的」）。

- 首屏：标题「一个 AI 助理，六个产品，一条流程」、一句话输入框、六个产品的 3D 轮转卡片（`components/platform/ProductOrbit.tsx`，纯 CSS 3D）。
- 六个产品各一屏，图文交替：AI 助理（新，第一块，入口 `/ai`）、租客护照、租约与租金记录、维修与服务网络、找经纪 · 服务商、Stayloop API。
- 每个产品的图是两层（`components/platform/ProductStage.tsx`）：首页影片同一组人物的新 3D 场景（`public/home/products/*.webp`，`scripts/demo/product-scenes.mjs` 用 gpt-image-2 从影片的定妆图生成，六次图像调用），前面站着真实的产品——首页那部手机演这个产品的场景、真实的审批卡、接口的真实返回。鼠标移动时两层各转几度。
- 整条流程、贯穿三件事（深色一屏）、四个身份入口（四张场景卡）换成首页的版式。

**没有变的**：房源和租客筛查仍不在这一页；只写普通账号今天能做的事；页面自己没有对话；清单仍是 `lib/nav/siteNav.ts`。

**查的资料**：
- agentic UX 的常见做法（意图预览、交还给人的出口、显示进度、不可逆的动作之前停一下、看得见的记忆控制、错误状态）：<https://smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/>。对照下来，意图预览、撤销、审计已经有；进度和错误状态是可以做的（进了清单第 5 项）。
- 同行：AppFolio Realm、Entrata（2026-03 宣布 100 多个内嵌 agent）、DoorLoop、Yardi Virtuoso 都在讲「AI-native / agentic」，面向的是物业公司；「每个人一个自己的助理、对外的事先批准」是这边不一样的地方。<https://www.entrata.com/press/entrata-introduces-the-multifamily-industrys-first-agentic-property-management-system-with-100-embedded-ai-agents>、<https://www.appfolio.com/articles/ai-native-real-estate-technology>

**验证**：本机预览在 1440、768、375 三个宽度看过截图，无横向溢出、控制台无报错；守卫 `platformRedesign20261230`（10 条）和原有读产品页的十个测试通过；全量 307 个文件 4646 条通过；线上冒烟 10/10、路由审计 167/167；线上页面和六张图都取得到。

**上线后**：用 WebKit（Playwright 1.65）看线上的 390 / 820 / 1366 三个宽度，版式正常、无报错；发现 390px 下两个对话组件挂载在看不见的盒子里，改成 `sm` 以下不加载（ship198）。

**没验证的**：WebKit 只看了英文界面；手机上不演手机演示（清单第 2 项）；深色模式没有；真实设备没看。

**自评**：目标 5 往前一步（产品页）。目标 1–4 这一轮没动——下一轮起按清单走。
