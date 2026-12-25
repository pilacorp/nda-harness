# NDA Harness · Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal** — Kiểm chứng DSH Desktop trước khi chọn điểm tích hợp, sau đó phát hành từng phần của NDA Harness với bằng chứng về quyền, tính toàn vẹn code và hiệu năng.

**Architecture** — DSH Host thực thi quyền, điều phối agent và cung cấp trạng thái cho panel hiện có. Python giữ workflow bền vững. OpenViking dùng Direct MCP, triển khai độc lập với luồng coding cục bộ.

**Tech Stack** — DSH Desktop 0.3.0-rc.4 là mốc cần kiểm tra lại, Cordis, JavaScript ESM, Node 24 cho thử nghiệm, Python 3, Git, OmniRoute và OpenViking v0.5.10 mục tiêu.

**Spec** — [Kiến trúc](../../../../NDA-Harness-Architecture.md) · [Đặc tả OpenViking](../../../../openviking-team-guide.md) · [Workflow đang chạy](../../../pack/workflow.md). Hai file đầu ở workspace cha. Khi bàn giao ra ngoài repo phải mang theo cả hai. Các API và tên file mới bên dưới là đề xuất triển khai nội bộ, không phải cam kết SDK của DSH.

## Global Constraints

- Một preset mặc định, Main cố định Implement. Decision chỉ chọn preset theo batch, không gọi ở bước phân loại, chọn skill hoặc task trực tiếp.
- Chính sách lấy từ target đã commit. Không bỏ kiểm tra quyền vì model hoặc UI báo đã duyệt. L1 được miễn quy trình GitHub nhưng không miễn kiểm tra scope hay bảo vệ diff dev.
- Tôn trọng thay đổi chưa commit. Không tự stage, commit, publish, thay profile thật, gọi dịch vụ có phí hoặc gỡ backend cũ trong các test mặc định. Mỗi task dưới đây là một đơn vị review và commit riêng khi được phép. Dùng repo fixture, profile tạm và dữ liệu tổng hợp.
- Giữ các ngưỡng ở mục 2, 5 và 11 của kiến trúc là biến thử nghiệm. Không dùng kết quả mock để bật capability production. Mỗi tính năng mới mặc định tắt đến khi đạt điều kiện liên quan.

## Review Focus

| Tình huống | Kết quả cần thấy | Task |
|---|---|---|
| Approval mất hiệu lực sau khi model đã nhận tool | Chặn tại lúc thực thi | 0B, 2 |
| Reload giữa lúc spawn và nhận ID hoặc callback cũ đến sau retry | Đối soát, không tạo hoặc hoàn tất trùng | 0C, 1, 3 |
| Main và Developer nhìn hai root khác nhau | Một kho task, kiểm chứng đúng snapshot từng checkout | 0D, 4 |
| Dev đổi file sau khi đã duyệt merge | Hủy xác nhận, không đụng index hoặc diff mới | 4 |
| Đổi project hoặc quyền trong khi MCP đang trả dữ liệu | Bỏ response cũ và cache, không ghi sai peer | 0E, 5 |

## Đối chiếu source tại ngày 2026-12-22

Đã đọc **working tree** nhánh `dev`, HEAD `2716f7d`. Trước khi viết kế hoạch có 131 dòng `git status --short`, trong đó `plugin/dsh/workflow.js`, `mcp.js`, runtime Python, `scripts/nda_harness/task_state.py` và một số test chưa tracked. Checkout sạch của HEAD chưa đủ tái lập kết quả. Giữ riêng thay đổi của người dùng. Chốt manifest đầu vào và đối chiếu file trước khi áp dụng plan ở nhánh khác.

| Nguồn hiện tại, dòng theo working tree | Đã có | Khoảng trống và tác động |
|---|---|---|
| [Manifest](../../../plugin/dsh/package.json#L7), [patch](../../../plugin/dsh/cordis.patch.yml#L1) | Engine `^0.3.0-rc.1`, Host, Client, hàng đăng ký workflow và MCP riêng | Chưa có preset mặc định và policy runtime trong bundle. Cần test cả gói cài, không chỉ import JS |
| [workflow.js](../../../plugin/dsh/workflow.js#L142) và [instructions](../../../plugin/dsh/workflow.js#L279) | `nda_workflow` gọi Python, lấy actor từ exec, `nda_handoff` chuẩn bị role | Instructions bắt delegate mọi task, model implement hardcode, role hiện là implementer/implementation-reviewer. Cần chuyển đổi tên và tách L1 khỏi L2 |
| [project.py](../../../scripts/nda_harness/project.py#L201), [workflow.py](../../../scripts/nda_harness/workflow.py#L150) | Validator chỉ nhận một số khóa, strict mặc định, từ chối fast, đọc baseline Git | Thêm thẳng `task_classification` sẽ lỗi. Phải cập nhật cả validate, đọc, ghi lại và package |
| [task_state.py](../../../scripts/nda_harness/task_state.py#L55) và [phân vai](../../../scripts/nda_harness/task_state.py#L159) | State v1, atomic save, revision tăng, actor riêng, reviewer mới, một implementer/task | `expected_revision` tùy chọn. Atomic replace chưa bảo đảm hai writer không cùng nhận một revision. Không đơn giản đổi implementer thành danh sách rồi bỏ kiểm tra actor |
| [Snapshot](../../../scripts/nda_harness/task_state.py#L98), [verify](../../../scripts/nda_harness/task_state.py#L486) | Hash diff HEAD, staged và untracked, kiểm tra lại sau review | Chưa lưu nguồn gốc hunk, chưa có snapshot riêng assignment và bản tích hợp. Digest chung không đủ cho patch an toàn |
| [Host](../../../plugin/dsh/index.js#L285), [Client](../../../plugin/dsh/client.js#L26) | GitHub, local tasks và workspace follow | Panel đọc trạng thái. Bổ sung command Host xác thực để nâng level và duyệt conflict, không lưu approval trong UI |
| [Skill selection](../../../scripts/nda_harness/skill_selection.py#L55) | Catalog, revision và lựa chọn specialist | Chưa phải khóa phiên bản gói theo task. Tách skill khỏi sub-preset và Decision |
| [MCP](../../../plugin/dsh/mcp.js#L140), [builder](../../../scripts/nda_harness/plugin_build.py#L152), [adapter](../../../scripts/nda_harness/adapters/common.py#L35) | Hindsight OAuth và Context7. Build riêng ba gói marketplace | Không thể chỉ đổi URL. Tách tài khoản, prompt, import bank, tests và runtime DSH. Giữ Context7 |

### Kết quả baseline đã chạy

Chạy tại `nda-harness/`. Đây là kết quả logic cục bộ trước thay đổi, chưa chạy Desktop end-to-end.

```sh
git status --short
git rev-parse HEAD
PYTHONPATH=scripts python3 -m nda_harness.task_state resolve --project .
node --test tests/dsh/*.test.*
PYTHONPATH=scripts python3 -m unittest discover -s tests -p 'test_task_state.py'
PYTHONPATH=scripts python3 -m unittest discover -s tests -p 'test_skill_selection.py'
cmp scripts/nda_harness/task_state.py plugin/dsh/runtime/nda_harness/task_state.py
cmp scripts/nda_harness/workflow.py plugin/dsh/runtime/nda_harness/workflow.py
```

Kết quả 13/13 file test Node, 11/11 test task state, 4/4 test skill selection. Hai cặp file Python giống nhau. Resolver trả `autonomous` từ `refs/remotes/origin/main` tại `9295d72`, `implementation_authorized=false`. Không suy ra mode từ HEAD hoặc file local. `test_command` hiện là `true` nên phải chạy test thật để thu bằng chứng.

## Thứ tự và điều kiện mở tính năng

| Phase | Bàn giao | Phụ thuộc và cách lùi |
|---|---|---|
| 0 | Ma trận khả năng DSH, trace và quyết định có cần sửa core | Làm trước. Thiếu bằng chứng đồng nghĩa chưa hỗ trợ trên bản build đó |
| 1 | Runtime đồng bộ, state có revision, khôi phục và panel đọc | Sau 0A. Nếu lỗi, giữ bundle cũ và bản sao state |
| 2 | Main cố định, policy, L0/L1 và bảo toàn L2 | Sau 0B và 1. Tắt L1 để quay lại workflow hiện tại |
| 3 | Batch Decision, lifecycle, tool/prompt và skill cục bộ | Sau 0C và 2. Có thể phát hành chỉ đọc song song, ghi tuần tự |
| 4 | Developer song song và patch integration | Chỉ sau 0D và 3. Thiếu điều kiện thì tuần tự |
| 5 | OpenViking theo ba đợt đọc, ghi, Skill Hub | Có thể chuẩn bị staging sau 0E. Tích hợp sau 1–3, không phụ thuộc 4 |
| 6 | Benchmark, pilot và chuyển đổi có rollback | Chỉ bật phần đã qua kiểm chứng. Không buộc chờ OpenViking để pilot local |

## Phase 0 · Thử khả năng thật của DSH trước khi phát triển

**Quy trình chung.** Tạo `experiments/dsh-probe/` tách khỏi bundle phát hành, dùng profile thử và repo Git tạm có hai module và file canary. Dùng server OpenAI-compatible loopback trả SSE giả lập theo kịch bản để đo request DSH thực. Tách rõ ba loại bằng chứng logic mock, Desktop thật với model giả và Desktop thật với OmniRoute. Sau mỗi ca, so sánh baseline không probe, đóng profile thử và xác nhận profile dev không thay đổi.

Mỗi ca ghi `{build,hostVersion,pluginRevision,profileKind,caseId,sessionAlias,taskAlias,step,model,toolNames,event,elapsedMs,result,reason}` vào JSONL cục bộ. Chỉ ID giả, tên tool và thời gian. Không ghi prompt, code, token xác thực hoặc header. Đưa bảng kết luận đã lọc vào `docs/dsh-capabilities.md` theo build, kèm lệnh tái lập. Trạng thái gồm PASS, FAIL, BLOCKED hoặc NOT_RUN. Mỗi ca dưới đây khởi đầu NOT_RUN.

### Task 0A · Nạp bundle và nhận diện điểm mở rộng

- [ ] Tạo `tests/dsh/probe.test.mjs`, test `rejectMissingTrace` yêu cầu thiếu event hoặc chỉ có mock phải trả NOT_RUN cho Desktop. Chạy `node --test tests/dsh/probe.test.mjs`, xác nhận đỏ do thiếu runner.
- [ ] Tạo `experiments/dsh-probe/{package.json,cordis.patch.yml,index.js,run.mjs,fixture-server.mjs}`. Runner nhận `--case <id> --profile <temporary-profile>`, từ chối profile không do runner cấp. Cung cấp `evaluateTrace(caseId, events) → {result, reason}`. Chạy lại test tới xanh.
- [ ] Ghi version Desktop/Host, engine thực và danh sách service. Nạp bundle gốc trước, sau đó probe. Thử session mới, cũ, reload, disable, uninstall. Ghi lại preset registry, model selection, provider ID, panel, handler, lifecycle và cách cấu hình program tool.
- [ ] Đạt khi mỗi service đăng ký đúng một lần, tạo mới preset thử không đổi session đang chạy, gỡ hoàn nguyên. Nếu registry thiếu, chọn preset thủ công cho pilot và ghi rõ cần thay đổi Host nào.

### Task 0B · Quyền và thời điểm chốt tool

- [ ] Thêm `tests/dsh/probe-policy.test.mjs` và `experiments/dsh-probe/policy.js`. Viết ca `revokedAfterCapture` và `scopeLocalTool`. Oracle phải fail nếu canary đổi dù log báo deny.
- [ ] Ghi thứ tự nhận prompt, inbox claimed, model selection, tool capture, pre-step, request và execute. Đối chiếu body thật đã lọc trên loopback. Không đặt await vào claimed. Kiểm tra allow mask kế thừa, tool local, MCP, program tool, shell/job và native guard.
- [ ] Thử L0 → L1 → L2 trong cùng session, đổi phase giữ model, thu hồi approval giữa model response và tool call, Plan Mode, hai tab, cancel và queue. Mỗi request phải thấy đúng tool và đúng agent. Kiểm tra shell có thể ghi ngoài scope dù command bắt đầu bằng lệnh test hay không bằng fixture vô hại.
- [ ] Chạy `node --test tests/dsh/probe-policy.test.mjs` và Desktop case 0B. Không chứng minh được chặn ghi trước tác động thì không cấp shell tùy ý hoặc bật L1. Chọn tool test giới hạn hoặc checkout tách biệt. Nếu thiếu hook trước capture, giữ bộ tool an toàn và ghi yêu cầu core riêng.

### Task 0C · Spawn, batch, resume và compaction

- [ ] Tạo `tests/dsh/probe-lifecycle.test.mjs` cùng `experiments/dsh-probe/lifecycle.js`. Test `cancelDuringDecision` kỳ vọng 0 spawn, `lateEndAfterRetry` không chuyển completed, `reviewTwice` có hai ID.
- [ ] Trì hoãn kết quả batch giả. Gửi hai batch qua hai session, hủy một, retry cùng ID, kết thúc child ngược thứ tự. Kiểm tra có thể chờ trước spawn, chỉ định preset và combo ngay request đầu của child. Main luôn Implement. Không dựa vào hook đổi model Main theo từng prompt.
- [ ] Chạy `send_message` sau completion, sau reload và sau compaction. Kiểm tra marker riêng từng task, exact child ID, quyền, event start/end, attempt, khả năng cold resume của local so với external backend. Thử crash sau spawn trước lưu ID.
- [ ] Chạy `node --test tests/dsh/probe-lifecycle.test.mjs` và case 0C. Nếu không thể khôi phục actor, chặn revise cho tới khi có quy tắc thay actor được kiểm tra. Nếu không có hook compact, ghi checkpoint theo sự kiện và phục hồi trước bước kế tiếp.

### Task 0D · Cách ly checkout và giới hạn tài nguyên

- [ ] Tạo `tests/dsh/probe-worktree.test.mjs` và `experiments/dsh-probe/worktree.js`. Test `outsideCheckoutUntouched` kiểm tra cả file tool, shell, symlink, background job và resume.
- [ ] Đối chiếu `ctx.worktrees.create/enter/exit` với bản cài. Spawn hai child từ cùng base, chặn ghi đến khi xác nhận cwd. Cho mỗi child sửa file cùng tên tại hai checkout. Thử đọc/ghi canary ở workspace chính, kiểm tra path thực, branch và state root sau reload. Đổi cwd riêng chưa đủ chứng minh giới hạn ghi.
- [ ] Giả lập hết quota, setup thất bại, exit, archive, dirty checkout và crash bằng filesystem fixture. Chạy `node --test tests/dsh/probe-worktree.test.mjs` và case 0D. Phải giữ diff và worktree ngoài quyền sở hữu. Nếu thất bại khóa parallel write, vẫn cho parallel read-only.

### Task 0E · Direct MCP và chi phí prompt

- [ ] Tạo `tests/dsh/probe-mcp.test.mjs`, `experiments/dsh-probe/mcp.js` và `experiments/dsh-probe/cache.js`. Test `childCannotReadMemory`, `peerSwitchDropsResponse`, `cacheUsageMissingIsUnknown` với MCP fixture, không dùng key thật.
- [ ] Kiểm tra MCP registration, credentials, khả năng ẩn và chặn tool gốc theo actor, tách connection theo peer, thay key và unload. Nếu native registration không cách ly được, dùng adapter Host với allowlist. Nếu vẫn lộ dữ liệu, tắt tích hợp.
- [ ] Đo thứ tự prompt và schema do DSH serialize cho cùng hội thoại với 3 bộ tool. So sánh trước/sau compact. Chạy `node --test tests/dsh/probe-mcp.test.mjs` và case 0E. Chưa có gateway thật thì đánh dấu cache hit NOT_RUN.
- [ ] Review báo cáo 0A–0E. Với mỗi FAIL ghi cách lùi, phiên bản, bằng chứng, thay đổi plugin khả thi hoặc lý do phải sửa core. Không biến một thử nghiệm thất bại thành yêu cầu fork DSH mặc định.

## Phase 1 · Nền tảng dùng chung

**Cách chạy các task 1–6.** Thêm test trước, chạy lệnh ghi ở mỗi task để xác nhận đỏ đúng assertion hoặc thiếu module mới. Sau thay đổi, chạy lại cùng lệnh tới xanh và các lệnh baseline. Ghi kết quả cùng diff giới hạn trong file của task. Khi thay Python, đồng bộ runtime và chạy lại parity trước review. Không ghi đè file đang sửa nếu manifest đầu vào khác baseline.

### Task 1A · Đồng bộ bản phân phối

- [ ] Tạo `tests/test_dsh_runtime.py` với `test_clean_bundle_imports` và `test_runtime_drift`. Fixture bỏ task_state.py hoặc sửa nội dung phải fail. Chạy `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_dsh_runtime.py`.
- [ ] Tạo `scripts/nda_harness/dsh_bundle.py` với `check_runtime(source, destination) → list[str]` và chế độ sync vào thư mục tạm theo manifest. Dùng `scripts/nda_harness/` làm nguồn, so với `plugin/dsh/runtime/nda_harness/`. Báo file thiếu, thừa, sai nội dung. Không copy cache, profile hoặc credential.
- [ ] Kiểm tra `plugin/dsh/package.json`, `cordis.patch.yml`, export, assets, locale và runtime bằng package tạm. Xác nhận bản phát hành có cả file mới chưa tracked sau khi owner tích hợp. Builder marketplace không được coi là bằng chứng bundle Desktop chạy.

### Task 1B · Một kho state và panel đọc được revision

- [ ] Mở rộng `tests/test_task_state.py`. Test `test_two_writers_one_revision` chỉ cho một writer thắng. Task v1 đọc được sau upgrade, resume sau crash không mất approval. Chạy lệnh baseline task_state.
- [ ] Sửa `scripts/nda_harness/task_state.py`. Bao đọc–kiểm tra–ghi trong khóa theo task. Bắt buộc expected_revision với mutation mới, phân biệt status read-only và explicit recheck. Lưu revision, policy digest, level, scope, evidence và assignment riêng. Task v1 thiếu level giữ Full SDD, không tự cấp L1. Backup state cũ trước migration. Kiểm tra digest trước phục hồi.
- [ ] Sửa `plugin/dsh/workflow.js`, `index.js` và `client.js` trong cùng thư mục. Thêm `taskView(root, taskId) → {revision, level, reasons, stage, assignments, blockers}`. Hỗ trợ hai locale `locale/en.json` và `locale/vi.json`. Bổ sung `tests/dsh/client-logic.test.cjs` cho session cũ và workspace khác. Chạy `node --test tests/dsh/client-logic.test.cjs tests/dsh/workflow-tools.test.mjs`. UI stale không được ghi đè state mới.

## Phase 2 · Luồng Main trực tiếp và L2 tương thích

### Task 2A · Policy và phân loại

- [ ] Tạo `tests/test_task_policy.py`. Test biên ngay dưới, bằng và trên giới hạn file/dòng. Một dòng sửa quyền hoặc task mơ hồ phải lên L2. Config lạ, symlink, override chưa commit và mode fast không được nới quyền. Chạy `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_task_policy.py`.
- [ ] Tạo `scripts/nda_harness/task_policy.py` với `classify(intent, observed_scope, policy) → {level, reasons, scope}`. Main cung cấp đề xuất và risk flags. Host đo diff tích lũy từ snapshot task. Thiếu dữ liệu để kết luận L1 thì giữ chỉ đọc và yêu cầu đánh giá L2.
- [ ] Sửa `project.py`, `workflow.py` cùng thư mục để validate và giữ nguyên override sau setup. Trộn theo trường trên baseline, tính lại policy digest. Thử các giới hạn kiến trúc trong fixture trước khi chọn mặc định. Chạy thêm `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_project_enabled.py`.

### Task 2B · Main, guard và nâng level

- [ ] Tạo `tests/dsh/level-policy.test.mjs`. Test `simpleStrictNoDelegation` yêu cầu 0 Decision, 0 spawn, 0 GitHub. Test `promoteMidWrite` chặn ghi tiếp và lưu diff. Chạy `node --test tests/dsh/level-policy.test.mjs`.
- [ ] Tạo `plugin/dsh/preset.js` và `plugin/dsh/tool-policy.js` theo bằng chứng 0A–B. Đăng ký qua manifest và patch. `allowedTools(snapshot, role) → string[]` sắp thứ tự ổn định. `authorizeCall(actor, task, revision, tool, target)` kiểm tra quyền live trước tác động. Chọn tool trước capture, thu hồi mask khi đổi bước. Nếu không biết phạm vi ghi, không chạy bằng quyền L1.
- [ ] Bổ sung action `submit_mini_spec`, `self_review` và `escalate` vào `task_state.py` và schema `workflow.js`. Luồng L1 chỉ complete khi đúng Main, đúng snapshot, có test hoặc bằng chứng phù hợp và self-review. Giữ `_check_role` cho L2. Sửa `pack/workflow.md`, `pack/policy.md`, `plugin/skills/sdd-workflow/SKILL.md` và instructions cũ. Chỉ bật L1 trên client đã có guard.
- [ ] Thêm nút nâng Full SDD và lý do trên panel qua command Host có revision. Khi nâng task đang sửa, đóng quyền ghi, giữ tiến độ, kiểm tra issue/spec theo mode, không tự hạ. Chạy lại L2 feature, regression và autonomous trong `tests/test_task_state.py` cùng ca Desktop 0B.

## Phase 3 · Điều phối, bộ nhớ và skill local

### Task 3A · Decision theo batch và assignment bền vững

- [ ] Tạo `tests/dsh/delegation.test.mjs`. Test `partialBatchFallback` dùng hai task đúng, một trùng ID, một thiếu. Chỉ fallback task lỗi. Timeout → rule → Main, không tự retry model. Test `staleBatchNoSpawn`. Chạy `node --test tests/dsh/delegation.test.mjs`.
- [ ] Tạo `plugin/dsh/decision.js` với `resolveBatch(batch, signal) → {assignments, unresolved, reasons}`. Batch gắn session, task, revision và assignment ID. Chỉ gửi mục tiêu tối thiểu và danh sách preset hợp lệ. Validate JSON, ID, role, hủy và revision. Không nhận quyền, combo hoặc tool từ response. Xác nhận tên combo thực qua gateway thử trước khi bật.
- [ ] Tạo `plugin/dsh/delegation.js` với `dispatch(assignment, snapshot)`, một điểm spawn và dedupe theo task/assignment/attempt. Chuẩn hóa developer → implementer, code-reviewer → implementation-reviewer trong handoff và reviewer trong state. Explorer, architect và researcher không được submit thay specialist. Resolve preset cố định ở Host và chặn alternate spawn.
- [ ] Ghi pending trước spawn, đối soát child ID và run ID khi resume. Reuse đúng child khi revise, spawn reviewer mới mỗi vòng. Lưu dependency, test summary, artifact, retry và trạng thái cancel. Nếu không tìm lại được child sau crash thì báo blocked, tránh tạo trùng. Chạy case 0C trên hai task song song chỉ đọc và một Developer tuần tự.

### Task 3B · Prompt, skill lock và khôi phục

- [ ] Tạo `tests/dsh/context.test.mjs`. Test `lockedSkillAfterReload`, `reviewerNeverGetsAuthorConversation` và `sameStaticPrefix`. Chạy `node --test tests/dsh/context.test.mjs`.
- [ ] Tạo `plugin/dsh/context.js` với `buildContext(role, snapshot) → {core, instructions, dynamic}`. Tái sử dụng `handoffPrompt` trong `workflow.js`. Sau native compaction chỉ dựng lại phần động đã kiểm tra với Git và state. Panel hiển thị summary, blockers, trạng thái retry.
- [ ] Tạo `scripts/nda_harness/skill_lock.py` với `resolve_skill(skill_id, task_lock, project_pins, approved_catalog)`. Host kích hoạt skill bắt buộc theo phase, agent chọn optional. Ghi atomically nguồn, revision bất biến và digest toàn gói. Tôn trọng task lock trước project pin và latest approved, kiểm tra thu hồi trước cache. Không sửa schema skills.sh gốc.
- [ ] Mở rộng `tests/test_skill_selection.py` cho bản mới giữa task, hash file phụ sai, release bị thu hồi và offline. Chạy baseline skill, kiểm tra đóng gói tài nguyên vào bundle. Chưa có Hub thì chỉ cho nguồn cục bộ hợp lệ.

## Phase 4 · Developer song song có điều kiện

### Task 4A · Scheduler, checkout và giới hạn disk

- [ ] Tạo `tests/dsh/worktree-manager.test.mjs`. Test `twoSessionsShareQuota`, `dirtyWorktreeSurvivesRestart`, `unknownSetupIsSequential`. Chạy `node --test tests/dsh/worktree-manager.test.mjs` và case 0D.
- [ ] Tạo `plugin/dsh/scheduler.js` và `worktree-manager.js` với `reserve(project, assignment, estimate) → {mode, leaseId, reason}`. Chỉ cấp song song khi task độc lập, scope tách được, lợi ích dự kiến vượt setup/merge, quyền, disk và concurrency đủ. Dùng reservation liên tiến trình theo máy trước khi tạo. Tính cả checkout chờ review và build output. Khi thiếu dữ liệu, chạy tuần tự.
- [ ] Tái sử dụng cache theo lockfile, không dùng chung output ghi. Kiểm tra test command và dependency trước khi mở ghi. Giữ một actor cho từng work item có ID và scope riêng trong task cha, không nới một actor thành nhiều actor trên cùng item. Giữ state tại root gốc, xác minh implementation tại đúng checkout.
- [ ] Panel hiển thị quota, fallback và checkout còn giữ. Đối soát khi khởi động và cuối task. Chỉ dọn checkout có lease thuộc Harness, sạch, không còn tham chiếu và có bằng chứng tích hợp. Nếu còn diff thì giữ, không force remove. Đo tăng dung lượng qua nhiều vòng retry.

### Task 4B · Tích hợp patch và xung đột

- [ ] Tạo `tests/test_patch_integration.py` dùng Git fixture. Test `test_partial_index_unchanged`, `test_concurrent_edit_invalidates_acceptance`, file mới trùng untracked, rename, symlink, binary và lỗi giữa nhiều file. Chạy `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_patch_integration.py`.
- [ ] Tạo `scripts/nda_harness/patch_integration.py` với `prepare(base, patches, current) → {proposal_digest, paths, conflicts}` và `apply_checked(proposal, expected_snapshot)`. Thử trên bản sao. Đối chiếu blob, path, mode, index và nguồn thay đổi ngay lúc ghi. Nếu không bảo đảm nguyên vẹn, xuất patch để dev review, không apply.
- [ ] Sửa `plugin/dsh/index.js`, `client.js` và locale. Main chỉ tự xử lý conflict xác định giữa các agent. Nếu liên quan dev hoặc chưa rõ nguồn, hiện diff và yêu cầu Accept/Reject gắn revision cùng digest. Không tự stage, commit hoặc rollback thay đổi ngoài phạm vi. Dùng snapshot mới cho re-review và verification sau tích hợp. Từ chối hoặc lỗi phải giữ patch.
- [ ] Kiểm tra cleanup trường hợp checkout vẫn dirty. Chỉ cho phép làm sạch phần thay đổi của Harness khi đã chứng minh patch đã tích hợp, được bảo toàn và không có chỉnh sửa mới. Nếu chưa chứng minh được, giữ checkout tính vào quota và báo dev.

## Phase 5 · OpenViking

Chi tiết yêu cầu và oracle OV01–OV09 nằm trong [spec đã rà soát](../../../../openviking-team-guide.md). Staging do DevOps phụ trách. Release từng capability theo từng client.

### Task 5A · Direct MCP chỉ đọc

- [ ] Mở rộng `tests/dsh/mcp-servers.test.mjs` với `missingKeyKeepsPanelAndContext7`, `childCannotUseRawMcp`, `wrongPeerResponseDiscarded`. Chạy `node --test tests/dsh/mcp-servers.test.mjs`.
- [ ] Tạo `plugin/dsh/openviking.js`. `openForPrincipal(user, peer, credentialGeneration)` trả client giới hạn tool. Sửa `mcp.js` và patch để đăng ký có điều kiện, không yêu cầu Hindsight credentials cho OpenViking. Tạo `plugin/skills/openviking-context/SKILL.md`. Không dùng OAuth hoặc hook tự chụp transcript.
- [ ] Áp dụng allowlist, lọc query, scope, timeout và budget trong spec. Test Host cắt kết quả khi server trả hơn 5 mục dù client gửi limit. Thêm trạng thái kết nối và nguồn vào panel. Kiểm thử OV01–05, OV08 với synthetic staging. Đường không chứng minh được quyền thì tắt. Không đẩy secret vào manifest, CLI arguments hoặc trace.

### Task 5B · Capture và Skill Hub, bật độc lập

- [ ] Tạo `tests/dsh/ov-memory.test.mjs`. Test `timeoutAfterRememberIsUnknown`, `optOutSendsNothing`, `sameActorTwoPeers`. Chạy `node --test tests/dsh/ov-memory.test.mjs`.
- [ ] Thêm `captureApproved(summary, scope, revision) → {state, receipt}` trong `openviking.js`. Host kiểm tra opt-in, quyền, nội dung và dedupe. Sửa panel và locale cho xem trước, từ chối, đổi chế độ ghi theo user/project và trạng thái receipt. Lưu receipt cục bộ, không giả định API đã trích xuất thành công. Chạy OV03–06 trước khi cho phép ghi.
- [ ] Thêm provider catalog đã duyệt cho `skill_lock.py`. Chạy OV07, test skill được thay đổi trên Hub giữa hai vòng review. Không phụ thuộc semantic versioning native hoặc export gói qua MCP nếu chưa chứng minh.

### Task 5C · Ba client còn lại và chuyển đổi Hindsight

- [ ] Chạy `PYTHONPATH=scripts python3 -m unittest discover -s tests -p test_plugins.py` sau khi thêm fixture xác minh package không kèm key, giữ Context7, không cài hai đường capture.
- [ ] Cập nhật `scripts/nda_harness/{plugin_build,plugin_runtime,memory,mcp,mcp_error_log,cli,project}.py` và `adapters/common.py`. Tạo `plugin/openviking/mcp-proxy.mjs` dùng chung fixture với DSH. Build ba gói vào thư mục tạm. Kiểm tra import bank và Hindsight, hooks, `pack/`, docs, tests và archive trước khi gỡ dependency.
- [ ] Chạy OV09 riêng Claude Code, Codex, Cursor và DSH. Chỉ sau pilot, backup và xác nhận owner mới chuyển mặc định, gỡ `bank_select.py`, `hindsight.py` và asset cũ khi hết importer. Việc tắt server cũ là thay đổi vận hành riêng.

## Phase 6 · Benchmark và pilot

- [ ] Tạo `tests/dsh/benchmark.test.mjs` kiểm tra `missingUsageIsUnknown` và `mixedPhysicalModelsRejected`. Chạy `node --test tests/dsh/benchmark.test.mjs`. Tạo `experiments/dsh-probe/report.mjs` để tổng hợp trace theo build, task, model, arm, cache và trạng thái recall. Không gộp model vật lý khác nhau.
- [ ] Chạy `node ../benchmark-tools.mjs` làm đối chứng schema tổng hợp. Nó dùng request mô phỏng và UUID riêng mỗi arm. Chạy riêng benchmark Desktop trên cùng commit, task, prompt, điều kiện mạng và model vật lý. So sánh T3/OpenCode, DSH hiện hành và NDA. Với NDA so sánh tool tĩnh, theo level, theo phase, có/không recall và cold/warm. Tách benchmark chọn role khỏi tốc độ coding.
- [ ] Ghi số mẫu, p50/p95 khi đủ mẫu, token input/cached, TTFT, thời gian task đạt yêu cầu, thời gian đợi người, tỷ lệ test pass, rework, retry, lỗi quyền và disk đỉnh. Chốt ngưỡng cùng team trước chạy. Không chọn cấu hình chỉ vì giảm byte schema.
- [ ] Chạy `node --test tests/dsh/*.test.*` và `PYTHONPATH=scripts python3 -m unittest discover -s tests` trong môi trường test. Kiểm tra gói sạch, nâng cấp, gỡ, rollback và session đang mở. Lưu kết quả đã lọc vào `docs/dsh-pilot.md`. Mở lần lượt Main/SDD, delegation, parallel write, recall, capture, Skill Hub theo bằng chứng.
- [ ] Dừng rollout khi vượt quyền, mất diff/index, nhầm user/peer, lặp tác động hoặc hỏng state. Đóng capability lỗi, dừng cấp lease, giữ artifact, quay về bundle tương thích state đã kiểm tra. Không khôi phục đè dữ liệu mới bằng backup cũ.

**Mốc bàn giao đầu tiên** — Báo cáo 0A–0E, trace đã lọc, quyết định có cần thay đổi DSH core và danh sách capability mặc định tắt. Không dùng việc test logic đang xanh làm tiêu chí kết thúc phase 0.
