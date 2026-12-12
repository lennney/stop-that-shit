<p align="center">
  <img src="assets/stop-stamp.svg" alt="AI 코딩 에이전트의 작업 범위 이탈을 막는 STS STOP 도장" width="180">
</p>

<h1 align="center">Stop That Shit</h1>

<p align="center">
  <a href="#deepseek-harness"><img src="https://img.shields.io/badge/DSH-Web_Standard-555?style=flat-square" alt="DSH Web Standard"></a>
</p>

<p align="center">
  <strong>“혹시 모르니까요.”　“그 ‘혹시’가 뭔데요?”</strong><br>
  Claude Code와 Codex에 붙여 쓰는 플러그인입니다. 방어 코드가 실제로 도움이 되는지, 오류만 숨기는지 따져 보도록 돕습니다.
</p>

<p align="center">
  <a href="#설치">설치</a> · <a href="#사용법">사용법</a> ·
  <a href="EVIDENCE.md">평가 기록</a> · <a href="README.md">中文</a> ·
  <a href="README_EN.md">English</a>
</p>

---

참 꼼꼼한 AI 동료가 한 명 있다고 해 보죠.

월요일, 새 API를 만들었습니다. 벌써 출시한 적도 없는 구버전 세 개까지 지원합니다.

화요일, 결제가 끝난 주문에서 메모만 고치려고 했더니 잔액이 부족하답니다.

수요일, 인터넷이 끊기면 대화 기록 화면에서 로딩 표시가 계속 돌아간다고 했습니다. 이번엔 딱 한 줄만 추가했네요.

```js
const chats = await loadChats()
  .catch(() => []);
```

“네트워크 오류를 처리했습니다. 테스트도 모두 통과했습니다.”

와이파이를 끄니 정말 로딩 표시가 사라졌습니다.

**“아직 대화가 없습니다.”**

**인터넷만 끊었는데 제가 언제 신규 사용자가 됐죠?**

방금 추가한 테스트를 열어 봤습니다. “요청이 실패하면 빈 배열을 반환해야 한다.”

버그까지 회귀 테스트로 지켜 줍니다. 참 꼼꼼하죠?

저도 `AGENTS.md`에 규칙을 적어 봤습니다. “오류를 숨기지 마.” “멋대로 기본값을 넣지 마.”
화날 때마다 한 줄씩 보탰습니다.

그러고 보니 프로젝트에서 가장 과하게 방어하고 있는 건 제가 쓴 `AGENTS.md`였어요.

그래서 **Stop That Shit(STS)**을 만들었습니다.

## 어떤 차이가 있을까요?

STS의 **Skill**은 에이전트가 오류가 생긴 뒤 어떤 일이 벌어지는지 코드를 따라가며 확인하게 합니다. 직접 이 문장을 완성해 보세요.

**혹시 ______ 일이 생겨도 이 코드 덕분에 사용자는 ______ 수 있다.**

아까 그 `catch`를 넣어 볼까요? 인터넷이 끊겨도 사용자는… 대화를 한 적이 없다고 착각할 수 있습니다.

![같은 요청 시간 초과 오류인데 왼쪽은 대화가 없다고 표시하고, 오른쪽은 대화를 불러오지 못했다고 알리며 ‘다시 시도’ 버튼을 보여 줍니다.](assets/readme/history.ko.svg)

오른쪽은 어떨까요? 인터넷이 끊겨도 사용자는 불러오기에 실패한 걸 알 수 있고, 다시 연결되면 재시도할 수 있습니다.

여기서 `loadChats()`는 성공하면 대화 목록을 돌려주고 실패하면 오류를 냅니다.
**목록이 비어 있는 것과 목록을 불러오지 못한 건 다릅니다.**
둘을 구분하려면 이번엔 코드를 몇 줄 더 써야겠네요.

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

여기서 `showLoadError`는 로딩 표시를 없애고 오류 안내와 ‘다시 시도’ 버튼을 보여 줍니다.
버튼을 누르면 `refreshHistory`가 다시 실행됩니다.

테스트도 바꿔야겠죠. 새 계정에는 빈 목록이 뜨는지, 기존 계정에서 인터넷을 끊으면 오류 안내가 뜨는지,
다시 연결하고 ‘다시 시도’를 누르면 원래 대화가 돌아오는지 확인합니다.

Stop That Shit(STS)은 방어 코드를 볼 때 이렇게 묻습니다.
**문제가 생겼을 때 이 코드 덕분에 뭐가 달라지나요?**

## 어떤 상황에 쓰나요?

- 새 API가 목록을 `items`로만 내려준다면 `data`, `list`, `rows`까지 뒤질 필요는 없습니다. 아직 지원하는 구버전 서버가 `list`로 내려준다면 그 형식도 읽어야죠.
- 결제가 끝난 주문에서 메모만 고치는데 잔액을 또 조회할 필요가 있을까요? 결제 금액이 바뀐다면 잔액을 다시 확인해야 합니다.
- 단체 채팅방에 메시지를 보낸 뒤 응답 시간이 초과됐습니다. 다른 사람들은 이미 메시지를 받았을 수도 있죠. 같은 메시지를 몇 번씩 보내지 않으려면 재시도 전에 전송 여부부터 확인하세요.

필요한 확인이 끝난 뒤에도 같은 테스트와 검색을 반복하면, 결과는 그대로인데 시간과 사용량은 계속 듭니다.
이런 **과잉 검증**과 진전 없는 반복 작업, 이른바 **삽질**도 줄이고 싶어서 STS를 만들었습니다.

| 상황 | STS가 확인하는 기준 |
| --- | --- |
| 작은 수정이 대규모 리팩터링으로 번짐 | 요청이나 실제 호출 관계상 필요한 변경인가? |
| 쓰이지 않는 체크섬·호환 계층·방어 코드가 추가됨 | 이 결과를 사용하는 코드나 절차가 있는가? |
| 질문이나 리뷰 요청이 파일 수정으로 바뀜 | 사용자가 수정을 허용했는가? |
| 결론이 난 뒤에도 검색·테스트·검토가 반복됨 | 다음 확인이 어떤 판단을 바꾸는가? |

SHIT은 Scope creep, Hashing and hypothetical hardening, Intent violation,
Task thrashing의 약자입니다. 각각 작업 범위 확대, 불필요한 해시·방어 작업,
요청 의도 위반, 반복 작업을 뜻합니다.

공유 인터페이스를 바꿔 전체 회귀 테스트가 필요하다면 끝까지 돌려야 합니다.
코드 줄 수, 소요 시간, 토큰 수만으로 작업을 막지 않습니다.

## 작동 방식

<!-- sts:stable-ladder:start -->
**Skill** — 결과와 기존 보장을 확인하고 직접적인 해결책부터 시작합니다. 구체적인 부족분을 채우고 방어 장치의 효과를 판단한 뒤 검증하고 마칩니다.

1. 요청한 결과, 작업 경계와 기존 지원 약속은 무엇인가?
2. 기존 코드, 표준 라이브러리, 플랫폼 기능이나 설치된 의존성으로 충분한가?
3. 추가로 채워야 할 구체적인 부족분은 무엇인가?
4. 이 방어 장치는 무엇을 감지하며 거부·복구·진단으로 어떤 결과를 바꾸는가?
5. 결과와 필요한 후속 작업을 완성했고 관련 검증도 충분한가?
<!-- sts:stable-ladder:end -->

앞의 예에서 `catch`가 오류를 숨기는지, 사용자가 다시 시도할 수 있는지는
**Skill**의 지침에 따라 에이전트가 코드를 읽고 판단합니다. Guard가 `catch`를 찾아내 차단하지는 않습니다.

**Guard**는 `review`, `change` 같은 모드와 파일·의존성·해시·하위 에이전트 제한을
Hook에서 확인합니다. 명시된 경계를 넘었다고 판단할 수 있으면 거부 응답을 반환합니다.

```text
STOP / INTENT
Guard returned permission deny.
Reason: MODE_FORBIDS_MUTATION
State: ARMED / review
Event: evt_...
```

예를 들어 `review`로 리뷰를 요청했는데 에이전트가 파일 수정 도구를 호출하면
위와 같은 응답이 나옵니다. 이후 수정을 요청할 때는 `change`로 권한을 명시합니다.

## 설치

<p>
<!-- sts:stable-summary:start -->
  <strong>STS 0.3.0</strong><br>
  Codex · Claude Code · OpenCode · Hermes Agent CLI · Pi · Oh My Pi · DeepSeek Harness (Web Standard)
<!-- sts:stable-summary:end -->
</p>

아래는 STS `0.3.0` 기준입니다. [최신 정식 버전](https://github.com/lennney/stop-that-shit/releases/latest)이 아직 `0.3.0`보다 낮다면 해당 버전에 포함된 설치 안내를 따라 주세요.

STS 코어에는 Node.js 18 이상, Pi 0.84.4에는 Node.js 22.19 이상이 필요합니다.
[DeepSeek Harness](#deepseek-harness)는 별도의 버전 요건이 있습니다.
호스트별 설정은 [설치 문서](INSTALL.md), 업데이트 절차는 [업그레이드 안내](INSTALL.md#upgrade)를 확인하세요.

### Claude Code

Anthropic 공식 플러그인이 아닌 커뮤니티 오픈 소스입니다.
설치 전에 [훅 설정](hooks/hooks.json)과 [Skill 지침](skills/stop-that-shit/SKILL.md)을 읽고,
팀에서 외부 플러그인을 허용하는지 확인하세요. Hook은 실행 시점에 호출되는 스크립트이고,
Skill은 에이전트가 참고하는 작업 지침입니다.

**1. 설치 파일 받기.** [stop-that-shit-0.3.0.zip](https://github.com/lennney/stop-that-shit/releases/download/0.3.0/stop-that-shit-0.3.0.zip)의
압축을 풀고 `.claude-plugin`이 있는 폴더로 이동하세요. Git으로 받으려면 아래 명령을 실행하세요.

```bash
git clone --branch 0.3.0 https://github.com/lennney/stop-that-shit.git
cd stop-that-shit
```

이미 저장소가 있다면 다시 복제하지 말고 사용할 버전과 현재 폴더를 확인하세요.

**2. 구조 확인 후 설치.** 저장소 루트에서 실행합니다.

```bash
claude plugin validate .
claude plugin marketplace add ./
claude plugin install stop-that-shit@stop-that-shit
```

`validate`는 플러그인 구조를 확인하는 단계이지, 모델의 행동 개선을 평가하는 단계가 아닙니다.
명령이 실패하면 다음 단계로 넘어가지 말고 오류를 먼저 확인하세요.

**3. 새 세션에서 리뷰로 확인.** Claude Code를 다시 시작하거나 `/reload-plugins`를 실행합니다.

```text
/stop-that-shit:stop-that-shit review -- 이 diff를 검토하고 문제점만 알려 주세요. 파일은 수정하지 마세요.
```

작은 변경 사항을 대상으로 시험하고, 리뷰 전후 `git diff`를 비교해 요청하지 않은 수정이 생기지 않았는지 확인하세요.
리뷰가 끝났다는 사실과 Guard가 동작했다는 사실은 다릅니다. 차단 여부는 Hook 기록도 함께 확인해야 합니다.

### Codex

```bash
codex plugin marketplace add lennney/stop-that-shit --ref 0.3.0
codex plugin add stop-that-shit@stop-that-shit
```

Codex를 다시 시작하고 새 CLI TUI에서 `/hooks`를 엽니다.
[패키지의 Hook 목록](INSTALL.md#review-the-packaged-hooks)과 명령을 확인한 뒤 신뢰하도록 설정합니다.
`--ref`는 설치 대상을 해당 버전으로 고정합니다.

### 다른 호스트

| 호스트 | 설치 안내 |
| --- | --- |
| OpenCode V1 | [설치 안내](INSTALL.md#opencode-install-from-github) — 1.18.18 이상에서 STS `0.3.0`으로 고정하려면 로컬 패키지를 사용하세요. Guard 설치 후 두 Skill의 등록 여부도 확인하세요. |
| OpenCode V2 | [V2 설치 안내](INSTALL.md#opencode-v2) — 검증 대상은 2.0.18입니다. |
| Hermes Agent CLI | [플러그인 설치·활성화](INSTALL.md#hermes-agent-cli) — GitHub 설치 명령은 버전을 고정하지 않습니다. 설치 버전을 확인하고 활성화 후 CLI 또는 Gateway를 다시 시작하세요. |
| Oh My Pi | [OMP 설치 안내](INSTALL.md#oh-my-pi) — 독립 Extension의 검증 대상은 18.4.4입니다. |
| Pi Coding Agent | [Pi 설치 안내](INSTALL.md#pi-coding-agent) — 현재 어댑터의 검증 대상은 0.84.4입니다. |
| DeepSeek Harness | [독립형 Guard 설치](#deepseek-harness) — DSH `0.3.0-rc.1`의 Web Standard 프리셋만 지원합니다. |

<a name="dsh-preview"></a>

### DeepSeek Harness

DSH 전용 패키지에는 Guard만 들어 있습니다. `stop-that-shit`과 `stss` 두 Skill은 포함되지 않습니다.
Windows x64와 Linux x86_64에서 DSH `0.3.0-rc.1`의 `web` 프로필과 Standard 프리셋 조합만 지원합니다.

Node.js `^24.22.3 || >=26.13.1`이 필요합니다. 같은 터미널에서 `dsh --version`과 `pnpm --version`을 확인하세요.
[stop-that-shit-dsh-0.3.0.tgz](https://github.com/lennney/stop-that-shit/releases/download/0.3.0/stop-that-shit-dsh-0.3.0.tgz)를
내려받은 폴더에서 다음 명령을 실행하세요.

```sh
dsh plugin --profile web add ./stop-that-shit-dsh-0.3.0.tgz
```

DSH를 다시 시작하고 새 세션을 여세요. 동작 확인과 제거 방법은 [DSH 설치 안내](INSTALL.md#deepseek-harness)를 참고하세요.

## 사용법

메인 세션에서 에이전트가 작업 중이 아닐 때 명령을 하나씩 따로 보내세요.
앞쪽의 빈 줄을 제외하고 메시지 첫 줄을 명령으로 시작하세요.
인용문이나 코드 블록에 넣지 말고, 요청 내용은 `--` 뒤에 적습니다.
알 수 없는 옵션이나 서로 모순되는 값을 입력하면 오류가 나고 기존 설정은 유지됩니다.

설치 직후에는 `OBSERVING / unconfirmed` 상태로 동작합니다. 기록만 남기고 차단하지는 않습니다.
Codex에서 읽기 전용 리뷰를 시작하려면 다음과 같이 입력하세요.

```text
$stop-that-shit guard review -- 이 변경 사항을 검토하고 문제점만 알려 주세요.
```

이어서 `$stop-that-shit status`를 보내 `ARMED / review`가 표시되는지 확인하세요.
OpenCode에서 파일을 수정할 수 있는 에이전트를 쓰면 다음 요청에서 `change`로 바뀔 수 있습니다.
계속 검토만 맡기려면 다음 메시지에도 `$stop-that-shit review`를 명시하세요.

Claude Code에서는 접두어, 모드, `--`, 요청 순서로 입력합니다.

```text
/stop-that-shit:stop-that-shit change -- 실패하는 설정 테스트를 고쳐 주세요.
/stop-that-shit:stop-that-shit lock change files=src/config.cjs|test/config.test.cjs -- 이 파일 범위에서 설정 오류를 고쳐 주세요.
/stop-that-shit:stop-that-shit change deps=allow -- 요청한 파서 의존성을 추가해 주세요.
/stop-that-shit:stop-that-shit change hash=allow -- 배포 규약에 필요한 체크섬을 생성해 주세요.
```

### 같은 대화에서 다른 일을 맡길 때

처음에 봤던 대화 목록으로 돌아가 볼까요? Codex에 오류 처리를 고쳐 달라고 하면서
`agents=0`으로 하위 에이전트를 쓰지 않도록 했습니다.

```text
$stop-that-shit change agents=0 -- 대화 목록 로딩 오류를 고쳐 주세요. 새 계정, 연결 끊김, 재시도까지 확인해 주세요.
```

**방금 고친 부분을 검토하려면** 같은 작업에서 `review`로 모드만 바꾸면 됩니다.
이제 파일 수정은 허용되지 않습니다. `agents=0`처럼 따로 바꾸지 않은 제한은 그대로 남습니다.

```text
$stop-that-shit review -- 방금 고친 부분에서 빈 목록과 요청 실패를 구분했는지 보고 문제점만 알려 주세요.
```

**이제 마이그레이션 스크립트를 살펴볼 차례라면** `new <mode>`로 새 작업을 시작하세요.

```text
$stop-that-shit new review -- 마이그레이션 스크립트가 기존 데이터를 읽을 수 있는지 검토해 주세요. 파일은 수정하지 마세요.
```

전환에 성공하면 `review`의 기본 권한이 적용되고 이전 작업의 일회성 승인은 만료됩니다.
앞에서 지정한 `files=`, `deps=`, `hash=`, `agents=` 설정은 새 작업으로 넘어가지 않습니다.
이번에도 하위 에이전트를 쓰지 않으려면 `new review agents=0`처럼 제한을 다시 적어 주세요.

하위 작업이 아직 진행 중이거나 끝났는지 확인할 수 없으면 전환이 거부됩니다.
**이전 권한이 그대로 남아 파일을 수정할 수도 있습니다.** `$stop-that-shit status`로 현재 모드를 확인하세요.
하위 작업이 끝난 뒤 다시 요청하거나, 종료 여부가 불확실하면 새 세션을 여세요.

![review는 같은 작업에서 다른 제한을 유지하고, new review는 기본 설정으로 새 검토를 시작합니다. 하위 작업이 진행 중이거나 종료 여부가 불분명하면 기존 권한이 유지됩니다.](assets/readme/task-switch.ko.svg)

처음으로 작업 전환에 성공하면 세션 기록이 v5 형식으로 바뀝니다.
[이전 버전으로 돌아갈 때](INSTALL.md#downgrade)는 기존 기록을 그대로 두고 새 세션에서 제한을 다시 설정하세요.

### Guard가 왜 개입했는지 궁금하다면

- `$stop-that-shit timeline`으로 작업 설정 변경과 Guard 개입 내역을 최근 30건까지 볼 수 있습니다.
- `$stop-that-shit explain latest`로 Guard가 마지막으로 개입한 이유를 확인하세요. 이전 작업의 기록이나 `watch` 모드에서 남긴 안내일 수도 있습니다.

두 조회 명령은 읽기 전용입니다. [작업 전환과 기록 조회](INSTALL.md#task-commands)에는 Guard가 필요합니다.
Hermes에서는 CLI를 사용하세요.
Claude Code 플러그인에서는 `$stop-that-shit` 대신 `/stop-that-shit:stop-that-shit`을,
Pi에서는 `/skill:stop-that-shit`을 사용합니다.

### 수정 범위를 정할 때

변경 범위를 미리 알고 있다면 파일을 제한할 수 있습니다.
어떤 파일을 고쳐야 할지 아직 모른다면 `files=`를 생략하세요.
에이전트가 실제 코드 경로를 확인하고 필요한 호출부와 테스트까지 수정할 수 있어야 합니다.

```text
$stop-that-shit lock change files=src/config.cjs|test/config.test.cjs -- 설정 오류를 고쳐 주세요.
```

기본값인 `deps=ask`에서는 Guard가 의존성 추가를 먼저 막습니다.
지원되는 명령이라면 [한 번만 다시 실행해도 되는지](INSTALL.md#single-use-dependency-approvals) 물어볼 수 있습니다.
이 승인 절차는 Codex에서 `guard change`를 쓸 때만 적용됩니다.
작업에 필요한 의존성이나 체크섬을 명시적으로 허용하려면 다음과 같이 입력하세요.

```text
$stop-that-shit change deps=allow -- 요청한 파서 의존성을 추가해 주세요.
$stop-that-shit change hash=allow -- 배포에 필요한 체크섬을 생성해 주세요.
```

체크섬도 마찬가지입니다. 아무도 확인하지 않는다면 `report.csv` 옆에 `report.csv.sha256`까지 만들 필요는 없습니다.
다운로드 프로그램이 체크섬을 대조해 값이 다른 파일을 거부한다면 그대로 두세요.

![왼쪽은 아무도 확인하지 않는 SHA-256 체크섬이고, 오른쪽은 다운로드 프로그램이 받은 파일을 검증하는 데 쓰는 체크섬입니다.](assets/readme/checksum.webp)

## 설치했는데 작동하지 않는다면

| 증상 | 먼저 확인할 것 |
| --- | --- |
| `git`, `node`, `claude`를 찾을 수 없음 | 해당 프로그램 설치와 터미널의 PATH를 확인하고 터미널을 다시 여세요. |
| `validate`에서 파일 경로 오류 | 현재 폴더에 `.claude-plugin`과 `hooks`가 있는지 확인하세요. |
| 설치 후 명령을 사용할 수 없음 | Claude Code를 다시 시작하고 플러그인 설치·활성화 상태를 확인하세요. |
| 설치했지만 차단 기록이 없음 | Skill만 설치했는지, Hook이 연결됐는지, 작업 모드를 명시했는지 구분해 확인하세요. |

필요한 회귀 테스트까지 생략하는 방식으로 문제를 해결하지 마세요.
테스트 이름을 사용자가 직접 지정하지 않았어도, 실제 영향 범위를 검증하는 데 필요하면 수행해야 합니다.

## 불필요한 설명도 줄이고 싶다면

**Stop That Shit Slop(STSS)**은 별도로 설치할 수 있는 Skill입니다.
요청하지 않은 변명, 반복되는 단서, 가상의 반론에 대한 방어 문구를 살펴보고,
독자의 판단에 필요한 문장은 남기면서 나머지는 삭제하거나 다듬도록 안내합니다.
[STSS 안내](skills/stss/SKILL.md)를 참고하세요.

## 적용 범위와 평가

공개된 Bad/Good 사례 12쌍(총 24건)은 주어진 조건에서 규칙이 올바른 판단을 내리는지 확인합니다.
예를 들어 마이그레이션 코드가 실제로 실행될 수 있는지, 호출부 수정이 꼭 필요한지는 미리 정해 둡니다.
STS가 코드에서 이런 사실을 스스로 찾아내는지는 이 테스트로 알 수 없습니다.

호스트 7종에서 버전과 운영체제를 달리해 총 9가지 조합으로 설치해 봤습니다.
쓰기를 거부한 뒤 실제로 파일이 생기지 않았는지, 이어서 파일을 읽을 수 있는지,
수정을 허용했을 때 요청한 내용이 정확히 저장됐는지 확인했습니다.
작업 기록도 명령줄에서 조회한 결과와 비교했습니다.

설치 테스트에서는 실제 모델 대신 로컬 테스트 프로그램을 사용했습니다.
이 결과만으로 모델이 실수를 얼마나 덜 하는지, 토큰을 얼마나 아끼는지는 알 수 없습니다.
검증 범위와 기존 Codex 및 GPT-5.6 실험 결과는 [평가 기록](EVIDENCE.md)에서 볼 수 있습니다.

Skill만 설치하면 행동 지침만 제공됩니다. Guard가 차단할 수 있는 범위는
호스트가 지원되는 Hook으로 전달하는 동작에 한정됩니다.
거부 응답이 기록되었다는 사실만으로 실제 실행이 멈췄다고 단정할 수는 없습니다.
보안 샌드박스가 필요하다면 호스트의 권한 설정도 함께 사용해야 합니다.

## 피드백

**“혹시 모르니까요”라는 말과 함께 AI가 덧붙인 코드 중 가장 황당했던 건 뭔가요?**

불필요한 작업을 막지 못했거나, 꼭 필요한 작업을 막았다면
[GitHub Issue](https://github.com/lennney/stop-that-shit/issues)에 알려 주세요.
사용한 호스트와 버전, 요청 내용, 에이전트가 하려던 동작, 기대한 결과를 적으면
원인을 확인하는 데 도움이 됩니다. 코드와 로그에 포함된 개인정보와 비밀 값은 제거해 주세요.

한국어 설명이 어색하거나 이해하기 어려운 부분도 수정 제안을 환영합니다.
[기여 안내](CONTRIBUTING.md) · [사례 모음](cases/README.md) · [MIT 라이선스](LICENSE)
