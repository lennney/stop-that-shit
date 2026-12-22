<p align="center">
  <img src="assets/stop-stamp.svg" alt="Stop That Shit 的红色 STOP 印章" width="180">
</p>

<h1 align="center">Stop That Shit</h1>

<p align="center">
  <a href="https://github.com/lennney/stop-that-shit/releases/latest"><img src="https://img.shields.io/github/v/release/lennney/stop-that-shit?sort=semver&style=flat-square&color=111111&label=release" alt="最新正式版"></a>
  <a href="https://github.com/lennney/stop-that-shit/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/lennney/stop-that-shit/ci.yml?branch=main&style=flat-square&label=build" alt="构建状态"></a>
  <img src="https://img.shields.io/github/license/lennney/stop-that-shit?style=flat-square&color=111111" alt="MIT 许可证">
  <a href="#deepseek-harness"><img src="https://img.shields.io/badge/DSH-Web_Standard-555?style=flat-square" alt="DSH Web Standard"></a>
</p>

<p align="center">
  <strong>“以防万一。”　“防的是哪个万一？”</strong><br>
  给 Claude Code 和 Codex 用的插件，帮你分清哪些防御代码能救场，哪些只会把报错藏起来。
</p>

<p align="center">
  <a href="#前后对比">看个例子</a> ·
  <a href="#shit-是哪四种">SHIT</a> ·
  <a href="#快速安装">安装</a> ·
  <a href="#使用">拿我的 diff 试试</a><br>
  <a href="cases/README_CN.md">案例库</a> ·
  <a href="README_EN.md">English</a> ·
  <a href="README_KO.md">한국어</a>
</p>

---

你有个 AI 同事，写代码特别周到。

周一，接口刚写完。它已经兼容了三个从没存在过的老版本。

周二，你想给付过款的订单改个备注。它查了下你的余额，说钱不够。

周三，你让它修修断网后一直转圈的历史对话。这回它只加了一行。

```js
const chats = await loadChats()
  .catch(() => []);
```

“已处理网络异常，测试全部通过。”

你关掉 Wi-Fi。圈是不转了。

**“你还没有任何对话。”**

**我就断了个网，怎么成新用户了？**

你翻开它刚补的测试。第一条就写着“请求失败时，应返回空数组”。

好家伙，这下连 bug 都有回归测试护着了。真周到。

我也试过往 `AGENTS.md` 里补规则。“别吞异常”“别瞎加兜底”“别把 bug 写进测试预期里”。每气一次就补一条。

写到最后，整个项目里过度防御最严重的地方，居然是我的 `AGENTS.md`。

所以我做了 **Stop That Shit**，简称 **STS**。

## 前后对比

遇到“以防万一”，STS 的 **Skill** 让 Agent 顺着代码查下去，看看出错以后到底会怎样。你也可以自己填个空。

**万一 ______，有了这段代码，用户就能 ______。**

代入刚才那行 `catch`。万一断网，有了这段代码，用户就能……以为自己从来没聊过天。

![同样是断网，左边却说你还没有任何对话，右边会提示加载失败，允许重试。](assets/readme/history.zh.svg)

右边就说得通了。万一断网，用户知道加载失败，等网好了还能点一下重试。

**“查过了，确实没有”和“压根没查成”，是两回事。** 假设 `loadChats()` 成功时返回数组，失败时抛错。要把这两件事分开，这次反而得多写几行。

```js
async function refreshHistory() {
  let chats;
  try {
    chats = await loadChats();
  } catch (error) {
    return showLoadError(error, refreshHistory);
  }
  return chats.length ? showChats(chats) : showEmptyHistory();
}
```

这里的 `showLoadError` 会结束加载，显示错误，把“重试”接回 `refreshHistory`。项目里已经有这套处理，就接上去，别再写一套。

怎么验？新账号打开，确实没记录。老账号断网，看到加载失败。恢复网络点一下重试，原来的对话回来了。这三件事都得对。

**再看看你这位同事加的其他几层保险。**

- **接口今天才上线，哪来的三代老版本？** 文档只定义了 `items`，代码里却写着 `items ?? data ?? list ?? rows ?? []`。先查谁在发旧字段。真有旧版服务还在返回它，就把兼容和迁移做好。确认从没支持过，就别猜。
- **改个订单备注，为什么提示余额不足？** 这笔订单已经付过款，改备注又不扣钱。把余额检查留在真要扣款的地方。
- **点了一次发送，群里怎么有三条一样的消息？** 请求超时，消息可能已经发出去了。要重试，先查投递结果，或者让服务端认得这是同一条消息。
- **给 AI 的一条错答补了十条正则，怎么连对的也拦了？** 格式不对可以按格式拦。要判断一句话说得对不对，先拿一条措辞相近、意思正确的回答试试。

<details>
<summary>还有那个祖传的 SHA-256，留不留？</summary>

![导出 report.csv 时，没人读取的校验和可以省掉。下载器会校验并拒绝坏文件时，就要保留。](assets/readme/checksum.webp)

```js
await writeFile("report.csv", csv);
await writeFile("report.csv.sha256", createHash("sha256").update(csv).digest("hex"));
```

下游只读 `report.csv`，第二行算得再准也没人看。下载器会拿可信的摘要核对文件，对不上就拒绝导入？那两行都得留，用 `hash=allow` 放行。

</details>

这些是简化的例子。更多成对的例子见[案例库](cases/README_CN.md)。

## SHIT 是哪四种

- **S — Scope creep，范围膨胀。** 让它给按钮加个加载状态，回头一看，它在给后端设计限流器。
- **H — Hashing & hypothetical hardening，无用防御。** 凭空想出来的兼容层，没人读的校验和，还有上面那个把错误吃掉的 `catch`。
- **I — Intent violation，意图越界。** 你说只看，它上手就改。哪怕改对了，也得先问你。
- **T — Task thrashing，任务打转。** 同一份代码，同一个问题，测完又测，审完又审。要再跑一遍，先说清楚上一次漏了什么。

**把活干完。把多余的停下。**

**Skill** 帮 Agent 判断这行 `catch` 该怎么改。你说“只审查，别改文件”，**Guard** 就能在支持的工具写入前把它拦下来。它看见 `catch` 并不会自动盖个红章。

## 快速安装

<p>
<!-- sts:stable-summary:start -->
  <strong>STS 0.3.0</strong><br>
  Codex · Claude Code · OpenCode · Hermes Agent CLI · Pi · Oh My Pi · DeepSeek Harness (Web Standard)
<!-- sts:stable-summary:end -->
</p>

用 Claude Code、Codex 还是别的 Agent？展开你用的那个。只想让它学规矩，可以[只装 Skill](INSTALL.md#optional-skill-only)。要在动手前拦一下，就装 Guard。

下面按 STS `0.3.0` 写。如果[最新正式版](https://github.com/lennney/stop-that-shit/releases/latest)还没到这个版本，请用已发布版本随包的安装说明。

STS 核心需要 Node.js 18+。Pi 0.84.4 需要 Node.js 22.19+，DeepSeek Harness 的要求见下方。详见[完整安装说明](INSTALL.md)。

<details>
<summary>Claude Code</summary>

下载并解压 [stop-that-shit-0.3.0.zip](https://github.com/lennney/stop-that-shit/releases/download/0.3.0/stop-that-shit-0.3.0.zip)。进入包含 `.claude-plugin` 的目录，执行下面三条命令。

```bash
claude plugin validate .
claude plugin marketplace add ./
claude plugin install stop-that-shit@stop-that-shit
```

重启 Claude Code 或执行 `/reload-plugins`。试着让它只看不改。

```text
/stop-that-shit:stop-that-shit review -- 看一下这个 diff，只列问题，先别改。
```

</details>

<details>
<summary>Codex</summary>

```bash
codex plugin marketplace add lennney/stop-that-shit --ref 0.3.0
codex plugin add stop-that-shit@stop-that-shit
```

`--ref` 固定版本。重启 Codex，在新的 CLI 会话里输入 `/hooks`，对照[随包的 Hook 清单](INSTALL.md#review-the-packaged-hooks)逐条看过，确认后再信任。也可以把 [INSTALL_FOR_AGENTS.md](INSTALL_FOR_AGENTS.md) 交给 Codex 处理安装步骤。

</details>

<details>
<summary>OpenCode V1 / V2</summary>

V1 从 1.18.18 起可以全局安装仓库默认分支。要固定在 STS `0.3.0`，请用[本地包](INSTALL.md#opencode-install-from-github)。

```bash
opencode plugin github:lennney/stop-that-shit -g
```

这条命令装的是 Guard。重启后用 `$stop-that-shit review -- ...` 开始审查。两个 Skill 和可选的 `/sts` 别名需要另行配置。

V2 的安装命令不同，见 [V2 安装步骤](INSTALL.md#opencode-v2)。

</details>

<details>
<summary>Hermes Agent CLI</summary>

GitHub 安装命令跟随仓库默认分支。装好后先[核对版本](INSTALL.md#hermes-agent-cli)，再启用。

```sh
hermes plugins install lennney/stop-that-shit/.hermes-plugin --no-enable
```

```sh
hermes plugins enable stop-that-shit
hermes plugins list
```

启用后开一个新的 Hermes CLI 会话。用 Gateway 的话，重启对应的 Gateway。

```sh
hermes gateway restart
```

不需要每次使用都重启。启用、停用、更新、回退或重装后才需要重启对应进程。换任务和查记录请用 CLI。[Telegram 群聊和话题的限制](INSTALL.md#hermes-telegram)另有说明。

</details>

<details>
<summary>Pi Coding Agent</summary>

在 `@earendil-works/pi-coding-agent` `0.84.4` 验过。下面这条命令会安装扩展和两个 Skill。

```bash
pi install git:github.com/lennney/stop-that-shit@0.3.0
```

重启 Pi 或在终端界面执行 `/reload`，然后试试这条指令。

```text
/skill:stop-that-shit review -- 看一下这个 diff，只列问题，先别改。
```

也可以[从本地安装](INSTALL.md#pi-coding-agent)。

</details>

<details>
<summary>Oh My Pi</summary>

已在 `@oh-my-pi/pi-coding-agent` `18.4.4` 验过。把下面两处路径换成你解压 STS `0.3.0` 的位置。`--skills` 会一起加载两个 Skill。

```bash
omp -e /absolute/path/to/stop-that-shit/omp/stop-that-shit.ts --skills /absolute/path/to/stop-that-shit/skills --sts-contract "review agents=0 -- inspect"
```

用 `/sts status` 看当前设置。`/sts` 在终端界面和 RPC 都能用，终端界面还支持首行 `$stop-that-shit` 指令。见 [Oh My Pi 安装说明](INSTALL.md#oh-my-pi)。

</details>

<a name="dsh-preview"></a>
<a name="deepseek-harness"></a>

<details>
<summary>DeepSeek Harness · Web Standard</summary>

DSH 独立包只装 Guard，不含两个 Skill 和 STS 命令行工具。支持 Windows x64 和 Linux x86_64，使用 DSH `0.3.0-rc.1` 的 `web` 配置和 Standard 预设。

在同一终端检查 `node --version`、`dsh --version` 和 `pnpm --version`。Node.js 版本需满足 `^24.22.3 || >=26.13.1`。下载 [stop-that-shit-dsh-0.3.0.tgz](https://github.com/lennney/stop-that-shit/releases/download/0.3.0/stop-that-shit-dsh-0.3.0.tgz)，在下载目录执行以下命令。

```sh
dsh plugin --profile web add ./stop-that-shit-dsh-0.3.0.tgz
```

重启 DSH，打开新的 Web 主会话。验证和卸载见 [DSH 安装说明](INSTALL.md#deepseek-harness)。

</details>

## 使用

拿你手里的 diff 试试。下面用 Codex 举例。装好 Guard 后，在主会话里一次发一条，指令放在消息的第一个非空行。别把代码框一起贴进去。

```text
$stop-that-shit review -- 看这次 diff 里的兜底和重试。各自防什么？去掉会坏什么？先别改。
```

拿开头那行 `catch` 来说，光回一句“建议增强异常处理”没什么用。它得查到页面拿 `[]` 干什么，告诉你断网后用户会看见什么。

### 接着做，还是换件事？

查清楚了，放手让它改。这点事，一个 Agent 够了。

```text
$stop-that-shit change agents=0 -- 修好历史对话的加载错误。验一下空账号、断网和重试。
```

修好了，想再看看这次改动有没有漏掉什么。

```text
$stop-that-shit review -- 看一下刚才的 diff，只列问题，先别改。
```

还是同一件事。`review` 收回了写权限，刚才的 `agents=0` 仍然算数。

这个 bug 修完了。接下来看迁移脚本，聊天窗口不用换。

```text
$stop-that-shit new review -- 看一眼迁移脚本。旧数据还能读吗？先别改。
```

**继续做同一件事，直接换模式。换一件事，加个 `new`。** 切换成功后，旧的一次性批准失效，新任务从所选模式的默认设置开始。上一件事的 `files=`、`deps=`、`hash=` 和 `agents=` 都不会自动带过来。还想让它单干，就写 `new review agents=0`。

**没切过去呢？** 子任务还在跑，或者没法确认它已经结束，Guard 会告诉你切换失败。旧权限继续生效。**如果之前是 `change`，这一轮仍可能写文件。** 先单独发 `$stop-that-shit status` 看一眼。

![从 change 出发，review 保留其他限制，new review 重置为只读审查的默认设置。如果还有子任务未结束或状态不明，切换失败，原权限保留。](assets/readme/task-switch.zh.svg)

首次成功切换会把这段会话升级到 v5。要退回旧版，请[新开会话](INSTALL.md#downgrade)。

### 刚才为什么拦我？

```text
$stop-that-shit explain latest
```

看 Guard 上一次为什么介入。如果新任务里还没发生过拦截或提醒，看到的可能是上一件事的记录。

记不清什么时候改过权限了？

```text
$stop-that-shit timeline
```

看这个会话里最近 30 条权限变更和 Guard 介入记录。两条查询都只读。

[这三条命令](INSTALL.md#task-commands)都需要 Guard。等主会话空闲后，分别发。Claude Code 插件把开头换成 `/stop-that-shit:stop-that-shit`，Pi 用 `/skill:stop-that-shit`，Oh My Pi 用 `/sts`。Hermes 用 CLI。OpenCode 里如果当前 Agent 可以编辑，下一轮还想只看，就再写一次 `review`。

### 红章管到哪里

只装 Skill，就没有下面这道拦截。

| 你说的话 | Guard 启用后，遇到它能识别的操作 |
| --- | --- |
| `review` 只审查、`answer` 只回答、`monitor` 持续观察 | 拦住写入 |
| `change` 允许修改 | 可以改，文件、依赖和委托等限制继续生效 |
| `files=src/**` | 拦住范围外的写入 |
| `agents=1` | 最多同时跑一个子 Agent |
| 没说可以加依赖 | 先停下，等你明确授权。部分 Codex 命令可以[单次批准](INSTALL.md#single-use-dependency-approvals) |
| 没说需要校验和 | 拦住能识别的哈希操作 |
| `watch` | 只观察，不拦截 |

在 `review`、`answer` 和 `monitor` 下，默认的 `guard` 会拦截已识别的写入。遇到无法判断的脚本或工具，单凭这一点不会拦截。模型仍须遵守只读要求，未知脚本可能写入文件。希望连这类调用也拦住时，用 `$stop-that-shit lock review`。需要隔离写入时，请使用宿主沙箱。

<details>
<summary>怎么指定文件、依赖和子 Agent？</summary>

下面每行都是独立例子，挑需要的用。同一任务里没改的设置会保留，别一口气全贴进去。

```text
$stop-that-shit lock change files=src/config.cjs|test/config.test.cjs -- 只改这两个文件。
$stop-that-shit change deps=allow -- 加上我指定的解析器依赖。
$stop-that-shit change hash=allow -- 生成发布流程要核对的校验和。
$stop-that-shit change agents=1 -- 让一个子 Agent 独立跑测试。
```

还不知道全部受影响文件，就别急着锁 `files=`。先沿调用链查清楚。

</details>

Guard 不会看到 `cache`、`retry` 或 `migration` 就替你断定它们多余。各宿主能检查哪些操作，见[宿主适配说明](HOST-ADAPTER-CONTRACT.md)。

## 它怎么判断

读过相关代码，顺着调用链走一遍，再问五个问题。

1. **这次要交付什么？** 用户让你做什么，答应过支持什么？
2. **现成的够不够用？** 先看项目里已有的代码、标准库、平台能力和装过的依赖。
3. **还差什么？** 把现在缺的补齐，别替想象中的下一个需求开工。
4. **这层防御真有用吗？** 有用的留，没用的省。吞错报成功、重试扣两次款的，得修。
5. **活干完了吗？** 该交的交了，该验的验了，没新问题就停。

没弄清老代码为什么要做这层保护，先查清楚再动。能说清风险来自哪里，就不用等真出一次事故。

代码行数、文件数量和检查次数都替你做不了这个判断。[完整规则](skills/stop-that-shit/SKILL.md)

## 验证到了什么

写着“已拦截”，文件到底改没改？

我们把 STS 装进七个宿主，分别试了不许写、继续读、允许写。拒绝后查文件有没有变，放行后再查写进去的内容对不对。OpenCode 的 V1 和 V2 分开测，DeepSeek Harness 在 Windows 和 Linux 各测一次，共九条安装路径。模型用的是本地替身。

[案例库](cases/README_CN.md)里还有 12 组、24 个用例。比如，给同一段旧格式兼容代码换个条件，看看还有没有人在用。这些测试把条件直接交给规则，检查它该拦时拦、该放时放。模型自己能不能看出这个区别，得另测。

[完整证据](EVIDENCE.md)里也保留了以往 Codex / GPT-5.6 对照中没看出差别的结果。想自己跑一遍，见[对照测试说明](evals/codex-paired/README.md)。

## 可选：Stop That Shit Slop（别再废话）

Agent 活干完了，嘴还没停。STSS 帮它把话说直接，别把真正影响判断的条件也删了。拿迁移工期打个比方。

```text
输入：我们也许大概有可能在六到八周内完成迁移，具体取决于访问审批。
输出：预计六到八周完成迁移，前提是获得访问审批。
```

时间范围和审批条件都保留。如果审批必须在工作开始前完成，就应明确写成“获得审批后，预计需要六到八周”。

Codex、Claude Code 的完整插件和 Pi 包都带 STSS。其他安装方式见[各宿主说明](INSTALL.md)。也可以单装，不需要 Hook。在仓库根目录执行下面这条命令。

```bash
npx skills add ./skills/stss --global
```

直接贴文本，默认用 `rewrite` 改写。只想听意见，用 `audit`。

| 宿主 | 改写 | 审核 |
| --- | --- | --- |
| Codex | `$stss rewrite -- 把这个提案写直接。` | `$stss audit -- 找出防御性废话。` |
| Claude Code 插件 | `/stop-that-shit:stss rewrite -- ...` | `/stop-that-shit:stss audit -- ...` |
| Claude Code 单独 Skill | `/stss rewrite -- ...` | `/stss audit -- ...` |
| Pi | `/skill:stss rewrite -- ...` | `/skill:stss audit -- ...` |

完整方法见 [STSS Skill](skills/stss/SKILL.md)，成对案例和必须保留的反例见 [STSS examples](skills/stss/references/examples.md)。

## FAQ

**所以 checksum 都该删？**

去重、校验发布包、跳过已经处理的文件，哪样都用得上。先问问谁在用，发现不对会怎么办。

**刚装上，为什么还没拦？**

默认是 `OBSERVING / unconfirmed`，先看着。想只读审查，先发 `$stop-that-shit guard review`，等这一轮结束，再单独发 `$stop-that-shit status`。看到 `ARMED / review`，才确认 Guard 正在按只读模式检查。之前用过 `off` 的话，重新启用时别漏了 `guard`。

还没反应？先看[安装自检](INSTALL.md#run-a-smoke-test)。拿到完整安装包或源码，也能在根目录跑 `npm run sts -- doctor --host all`。它帮你找安装位置，插件在当前会话里有没有生效还得实测。

**红章是不是说明动作绝对没执行？**

红章说明 Guard 回了拒绝。文件到底改没改，还得看文件。日志里的 `hostEffect: unobserved` 就是这个意思。安全隔离由宿主的沙箱负责。

**会保存我的代码和对话吗？**

Guard 的运行记录不保存代码和对话正文。会话状态会另存你指定的文件范围、关联 ID 和指令错误等信息。分享前先看一眼，详见[隐私说明](PRIVACY.md)。

**怎么更新、卸载或参与开发？**

见[升级步骤](INSTALL.md#upgrade)、[更新检查](INSTALL.md#check-for-updates)、[停用与卸载](INSTALL.md#disable-or-uninstall)、[本地开发](INSTALL.md#local-guard-development)和[更新记录](CHANGELOG.md)。

## 把反例发过来

**你见过最离谱的“以防万一”是什么？**

本来让它干什么，它多防了一手，结果把什么防没了？[提交 Bad Case](https://github.com/lennney/stop-that-shit/issues/new?template=bad-case.yml)。

哪几行看着多余，真出事时却救了场？如果 STS 还想拦它，[提交 Good Case](https://github.com/lennney/stop-that-shit/issues/new?template=good-case.yml)。这个同样重要。

说清你的请求、它多做或少做了什么，以及哪个事实会改变判断。参考[案例库](cases/README_CN.md)，脱敏和复现方法见[贡献指南](CONTRIBUTING.md)。

我不想再往 `AGENTS.md` 里补一百条“不要”，只希望新案例能让下一次判断更准。

觉得有用，给个 [Star](https://github.com/lennney/stop-that-shit)。也欢迎在 [LINUX DO](https://linux.do) 交流。

## License

[MIT](LICENSE)
