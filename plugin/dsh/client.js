/**
 * Client half of the NDA Harness SDD bundle.
 *
 * Shows the GitHub issues assigned to you, in the repositories this workspace
 * contains, as the unit of work. Pressing one opens a detail tab in the right
 * sidebar with its developer spec, the spec's pull request, its reviewers, and
 * the stage recorded locally.
 *
 * Live GitHub facts come from the cache the Host half writes; the spec and the
 * task record are read from the checkout. Read-only: this half writes no file,
 * opens no network request, and grants no approval.
 */
window.__ModuleLoader__.load({
  id: '@local/nda-harness',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'ndaHarness'
    const SECTION_ID = 'nda-harness'
    const TAB_ID = '@local/nda-harness/issue'
    const TAB_KIND = 'nda-harness-issue'
    const REFRESH_COMMAND = 'nda-harness-refresh'
    const FULL_SDD_COMMAND = 'nda-harness-full-sdd'
    const ACCEPT_CONFLICT_COMMAND = 'nda-harness-accept-conflict'
    const REJECT_CONFLICT_COMMAND = 'nda-harness-reject-conflict'
    const CAPTURE_REJECT_COMMAND = 'nda-harness-capture-reject'
    const CAPTURE_MODE_COMMAND = 'nda-harness-capture-mode'
    // Ordered from the going-forward convention to the older locations.
    const SPEC_DIRS = ['docs/sdd', 'specs', 'docs/superpowers/specs']
    const TASK_DIR = '.nda-harness/tasks'
    const HEADER_LINES = 40
    const TASK_LINES = 60
    const SPEC_BODY_LINES = 600
    const MAX_SPECS = 200
    const MAX_ROWS = 5
    const READ_CONCURRENCY = 8
    const WATCH_DEBOUNCE_MS = 200
    const CACHE_MAX_LINES = 4000
    const ROOT_HINTS = ['specs', 'docs', '.nda-harness']
    const MAX_ROOTS = 24
    const MAX_WATCHES = 8

    /** Stages that mean the work is finished, so its row belongs under Recently done. */
    const DONE_STAGES = new Set(['completed'])

    const ISSUE_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/([1-9][0-9]*)/
    const SHA256 = /\b[0-9a-f]{64}\b/
    const DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?Z?)?$/

    const en = {
      'section.title': 'NDA Harness',
      'row.spec': 'Spec',
      'row.stage': 'Stage',
      'row.specPr': 'Spec PR',
      'row.implPr': 'Code PR',
      'row.reviewers': 'Reviewers',
      'row.labels': 'Labels',
      'row.updated': 'Updated',
      'row.blocker': 'Blocker',
      'row.summary': 'Summary',
      'row.retry': 'Retry',
      'row.revision': 'Revision',
      'row.level': 'Level',
      'row.quota': 'Quota',
      'row.fallback': 'Fallback',
      'row.checkouts': 'Checkouts',
      'level.fullSdd': 'Full SDD',
      'panel.promoteFullSdd': 'Promote to Full SDD',
      'panel.promoteReason': 'Reason',
      'panel.acceptConflict': 'Accept conflict',
      'panel.rejectConflict': 'Reject conflict',
      'panel.originalDiff': 'Original diff',
      'panel.currentDiff': 'Current changes',
      'panel.proposedMerge': 'Proposed merge',
      'panel.conflict': 'Conflict',
      'panel.summary': 'Summary',
      'panel.retry': 'Retry',
      'panel.quota': 'Quota',
      'panel.fallback': 'Fallback',
      'panel.checkouts': 'Checkouts',
      'panel.openviking': 'OpenViking',
      'panel.sources': 'Sources',
      'panel.capturePreview': 'Capture preview',
      'panel.captureReject': 'Reject capture',
      'panel.captureMode': 'Capture mode',
      'panel.captureReceipt': 'Capture receipt',
      'panel.skillHub': 'Skill Hub',
      'note.stale': 'This task changed. Refresh before writing.',
      'state.open': 'Open',
      'state.closed': 'Closed',
      'state.draft': 'Draft',
      'status.noSpec': 'no spec',
      'status.specDraft': 'spec drafted',
      'status.specReview': 'spec in review',
      'status.specApproved': 'spec approved',
      'status.specMerged': 'spec merged',
      'status.implementing': 'implementing',
      'status.done': 'merged',
      'status.closed': 'closed',
      'stage.specification': 'Specification',
      'stage.implementation': 'Implementation',
      'stage.intake': 'Intake',
      'stage.spec_drafting': 'Spec drafting',
      'stage.spec_review': 'Spec review',
      'stage.planning': 'Planning',
      'stage.implementing': 'Implementing',
      'stage.implementation_review': 'Implementation review',
      'stage.verifying': 'Verifying',
      'stage.completed': 'Completed',
      'stage.blocked': 'Blocked',
      'type.bugfix': 'Bug fix',
      'review.APPROVED': 'approved',
      'review.CHANGES_REQUESTED': 'changes requested',
      'review.REVIEW_REQUIRED': 'review required',
      'review.COMMENTED': 'commented',
      'review.DISMISSED': 'dismissed',
      'checks.SUCCESS': 'checks passed',
      'checks.FAILURE': 'checks failed',
      'checks.PENDING': 'checks running',
      'checks.ERROR': 'checks errored',
      'checks.EXPECTED': 'checks expected',
      'note.recentlyDone': 'Recently done',
      'note.more': '{count} more',
      'note.fewer': 'Show fewer',
      'note.noIssues': 'No local tasks or assigned issues in this workspace.',
      'note.noIssuesHint': 'Start a local task with NDA Harness, or assign an issue on GitHub.',
      'note.loading': 'Reading issues…',
      'refresh.action': 'Refresh',
      'refresh.busy': 'Refreshing…',
      'refresh.failed': 'Refresh failed. {reason}',
      'refresh.unavailable': 'Refresh needs an open session.',
      'live.count': '{count} issues',
      'live.countOne': '1 issue',
      'note.localOnly': 'Local only — sign in with {command} for live status.',
      'note.asOf': 'GitHub as of {time}',
      'note.asOfStale': 'GitHub as of {time} — {age} ago',
      'note.noCache': 'Waiting for the first GitHub read…',
      'note.localTasks': 'Local tasks are read from the checkout; GitHub status is not required in autonomous mode.',
      'note.localRepo': 'Local workspace',
      'note.specPending': 'No spec has been submitted yet.',
      'governance.post_spec': 'Waiting for strict spec governance evidence.',
      'governance.complete': 'Waiting for strict implementation PR verification.',
      'note.openOnGitHub': 'Open on GitHub',
      'note.openPreview': 'Open in file preview',
      'note.specMissing': 'No spec file is linked to this issue yet.',
      'note.drift': 'The issue text was edited at {time}, after this spec recorded its fingerprint. Re-check the spec against the issue.',
      'note.failures': 'Could not read {repos}.',
      'error.read': 'Could not read this workspace.',
      'error.noViewer': 'The right sidebar is unavailable, so the details cannot open here.',
      'aria.openIssue': 'Open issue #{number} details',
      'aria.openLocal': '{mode}: {title} — {status}',
      'view.title': 'Tasks',
      'view.subtitle': 'Local SDD tasks and assigned GitHub issues in this workspace',
      'view.repo': 'Repository',
      'pick.title': 'Pick an issue',
      'pick.empty': 'No local tasks or assigned issues in this workspace.',
      'pick.hint': 'This item is no longer listed. Pick another, or use the Tasks tab.',
    }
    const vi = {
      'section.title': 'NDA Harness',
      'row.spec': 'Đặc tả',
      'row.stage': 'Giai đoạn',
      'row.specPr': 'PR đặc tả',
      'row.implPr': 'PR mã nguồn',
      'row.reviewers': 'Người review',
      'row.labels': 'Nhãn',
      'row.updated': 'Cập nhật',
      'row.blocker': 'Điểm chặn',
      'row.summary': 'Tóm tắt',
      'row.retry': 'Thử lại',
      'row.revision': 'Phiên bản',
      'row.level': 'Mức',
      'row.quota': 'Hạn mức',
      'row.fallback': 'Dự phòng',
      'row.checkouts': 'Checkout còn giữ',
      'level.fullSdd': 'Full SDD',
      'panel.promoteFullSdd': 'Nâng lên Full SDD',
      'panel.promoteReason': 'Lý do',
      'panel.acceptConflict': 'Chấp nhận xung đột',
      'panel.rejectConflict': 'Từ chối xung đột',
      'panel.originalDiff': 'Diff gốc',
      'panel.currentDiff': 'Thay đổi hiện tại',
      'panel.proposedMerge': 'Bản merge đề xuất',
      'panel.conflict': 'Xung đột',
      'panel.summary': 'Tóm tắt',
      'panel.retry': 'Thử lại',
      'panel.quota': 'Hạn mức',
      'panel.fallback': 'Dự phòng',
      'panel.checkouts': 'Checkout còn giữ',
      'panel.openviking': 'OpenViking',
      'panel.sources': 'Nguồn',
      'panel.capturePreview': 'Xem trước nội dung lưu',
      'panel.captureReject': 'Từ chối lưu',
      'panel.captureMode': 'Chế độ ghi',
      'panel.captureReceipt': 'Biên nhận capture',
      'panel.skillHub': 'Skill Hub',
      'note.stale': 'Tác vụ này đã đổi. Hãy làm mới trước khi ghi.',
      'state.open': 'Đang mở',
      'state.closed': 'Đã đóng',
      'state.draft': 'Bản nháp',
      'status.noSpec': 'chưa có đặc tả',
      'status.specDraft': 'đã soạn đặc tả',
      'status.specReview': 'đặc tả đang review',
      'status.specApproved': 'đặc tả đã duyệt',
      'status.specMerged': 'đã merge đặc tả',
      'status.implementing': 'đang triển khai',
      'status.done': 'đã merge',
      'status.closed': 'đã đóng',
      'stage.specification': 'Đặc tả',
      'stage.implementation': 'Triển khai',
      'stage.intake': 'Tiếp nhận',
      'stage.spec_drafting': 'Soạn đặc tả',
      'stage.spec_review': 'Review đặc tả',
      'stage.planning': 'Lập kế hoạch',
      'stage.implementing': 'Triển khai',
      'stage.implementation_review': 'Review triển khai',
      'stage.verifying': 'Kiểm chứng',
      'stage.completed': 'Hoàn tất',
      'stage.blocked': 'Đang chặn',
      'type.bugfix': 'Sửa lỗi',
      'review.APPROVED': 'đã duyệt',
      'review.CHANGES_REQUESTED': 'yêu cầu sửa',
      'review.REVIEW_REQUIRED': 'cần review',
      'review.COMMENTED': 'đã bình luận',
      'review.DISMISSED': 'đã bỏ qua',
      'checks.SUCCESS': 'kiểm tra đạt',
      'checks.FAILURE': 'kiểm tra lỗi',
      'checks.PENDING': 'đang kiểm tra',
      'checks.ERROR': 'kiểm tra lỗi',
      'checks.EXPECTED': 'chờ kiểm tra',
      'note.recentlyDone': 'Vừa hoàn thành',
      'note.more': '{count} mục nữa',
      'note.fewer': 'Thu gọn',
      'note.noIssues': 'Không có tác vụ cục bộ hoặc issue được giao trong workspace này.',
      'note.noIssuesHint': 'Bắt đầu tác vụ cục bộ bằng NDA Harness hoặc tự gán issue trên GitHub.',
      'note.loading': 'Đang đọc issue…',
      'refresh.action': 'Làm mới',
      'refresh.busy': 'Đang làm mới…',
      'refresh.failed': 'Làm mới thất bại. {reason}',
      'refresh.unavailable': 'Cần một phiên đang mở để làm mới.',
      'live.count': '{count} issue',
      'live.countOne': '1 issue',
      'note.localOnly': 'Chỉ dữ liệu cục bộ — đăng nhập bằng {command} để xem trạng thái trực tiếp.',
      'note.asOf': 'GitHub lúc {time}',
      'note.asOfStale': 'GitHub lúc {time} — {age} trước',
      'note.noCache': 'Đang chờ lần đọc GitHub đầu tiên…',
      'note.localTasks': 'Tác vụ cục bộ được đọc từ checkout; chế độ autonomous không cần trạng thái GitHub.',
      'note.localRepo': 'Workspace cục bộ',
      'note.specPending': 'Chưa có đặc tả nào được gửi.',
      'governance.post_spec': 'Đang chờ bằng chứng quản trị đặc tả strict.',
      'governance.complete': 'Đang chờ xác minh PR triển khai strict.',
      'note.openOnGitHub': 'Mở trên GitHub',
      'note.openPreview': 'Mở trong trình xem tệp',
      'note.specMissing': 'Issue này chưa liên kết tệp đặc tả nào.',
      'note.drift': 'Nội dung issue đã được sửa lúc {time}, sau khi đặc tả ghi fingerprint. Hãy đối chiếu lại đặc tả với issue.',
      'note.failures': 'Không đọc được {repos}.',
      'error.read': 'Không đọc được workspace này.',
      'error.noViewer': 'Thanh bên phải không khả dụng nên không mở được chi tiết tại đây.',
      'aria.openIssue': 'Mở chi tiết issue #{number}',
      'aria.openLocal': '{mode}: {title} — {status}',
      'view.title': 'Tác vụ',
      'view.subtitle': 'Tác vụ SDD cục bộ và issue GitHub được giao trong workspace này',
      'view.repo': 'Kho mã',
      'pick.title': 'Chọn một tác vụ',
      'pick.empty': 'Không có tác vụ cục bộ hoặc issue được giao trong workspace này.',
      'pick.hint': 'Mục này không còn trong danh sách. Chọn mục khác hoặc dùng thẻ Tác vụ.',
    }

    const CSS = [
      '.nda-harness{display:flex;flex-direction:column;gap:1px;padding:0 0 4px;}',
      '.nda-harness-row{display:flex;align-items:center;gap:8px;width:100%;min-height:28px;',
      'padding:0 6px;border:0;border-radius:8px;background:transparent;',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;',
      'text-align:left;text-decoration:none;}',
      'button.nda-harness-row,a.nda-harness-row{cursor:pointer;}',
      '@media (hover:hover){button.nda-harness-row:hover,a.nda-harness-row:hover{',
      'background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));}}',
      'button.nda-harness-row:active,a.nda-harness-row:active{',
      'background:var(--dsw-alias-interactive-bg-active,var(--dsw-alias-bg-layer-2));}',
      'button.nda-harness-row:focus-visible,a.nda-harness-row:focus-visible{',
      'outline:2px solid var(--dsw-alias-focus-ring,var(--dsw-alias-brand-primary));outline-offset:-2px;}',
      '.nda-harness-glyph{flex:0 0 auto;display:block;}',
      '.nda-harness-glyph-idle{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.nda-harness-glyph-open{color:var(--dsw-alias-state-success-primary);}',
      '.nda-harness-glyph-attention{color:var(--dsw-alias-state-warn-primary);}',
      '.nda-harness-glyph-failed{color:var(--dsw-alias-state-error-primary);}',
      '.nda-harness-num{flex:0 0 auto;color:var(--dsw-alias-label-secondary);',
      'font-variant-numeric:tabular-nums;}',
      '.nda-harness-value{flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.nda-harness-status{flex:0 0 auto;max-width:42%;overflow:hidden;text-overflow:ellipsis;',
      'white-space:nowrap;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));',
      'font-size:11px;}',
      '.nda-harness-status-attention{color:var(--dsw-alias-state-warn-primary);}',
      '.nda-harness-status-failed{color:var(--dsw-alias-state-error-primary);}',
      '.nda-harness-note{padding:2px 6px;font-size:11px;line-height:16px;',
      'color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.nda-harness-error{color:var(--dsw-alias-state-error-primary);}',
      '.nda-harness-warn{color:var(--dsw-alias-state-warn-primary);}',
      '.nda-harness-group{padding:6px 6px 2px;font-size:11px;font-weight:600;',
      'color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      /* detail tab */
      '.nda-harness-tab{display:flex;flex-direction:column;gap:14px;height:100%;overflow:auto;',
      'padding:14px 16px 24px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;}',
      '.nda-harness-head{display:flex;flex-direction:column;gap:6px;}',
      '.nda-harness-title{font-size:15px;font-weight:600;line-height:22px;}',
      '.nda-harness-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;',
      'color:var(--dsw-alias-label-secondary);font-size:11px;}',
      '.nda-harness-chip{padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;',
      'font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);}',
      '.nda-harness-chip-warn{color:var(--dsw-alias-state-warn-primary);}',
      '.nda-harness-chip-ok{color:var(--dsw-alias-state-success-primary);}',
      '.nda-harness-chip-bad{color:var(--dsw-alias-state-error-primary);}',
      '.nda-harness-panel{display:flex;flex-direction:column;gap:4px;padding:8px 10px;',
      'border:1px solid var(--dsw-alias-border-l1);border-radius:10px;}',
      '.nda-harness-panel-title{display:flex;align-items:center;gap:6px;font-size:11px;font-weight:600;',
      'color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));',
      'text-transform:uppercase;letter-spacing:0.04em;}',
      '.nda-harness-line{display:flex;align-items:baseline;gap:8px;}',
      '.nda-harness-line-key{flex:0 0 84px;color:var(--dsw-alias-label-secondary);font-size:11px;}',
      '.nda-harness-line-value{flex:1 1 auto;min-width:0;overflow-wrap:anywhere;}',
      '.nda-harness-actions{display:flex;flex-wrap:wrap;gap:6px;}',
      '.nda-harness-action{padding:2px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;',
      'background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;',
      'line-height:18px;cursor:pointer;text-decoration:none;}',
      '@media (hover:hover){.nda-harness-action:hover{',
      'background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));}}',
      '.nda-harness-action:focus-visible{outline:2px solid ',
      'var(--dsw-alias-focus-ring,var(--dsw-alias-brand-primary));outline-offset:-2px;}',
      /* markdown */
      '.nda-harness-md{display:flex;flex-direction:column;gap:8px;overflow-wrap:anywhere;}',
      '.nda-harness-md h1,.nda-harness-md h2,.nda-harness-md h3{margin:6px 0 0;line-height:1.35;}',
      '.nda-harness-md h1{font-size:15px;font-weight:600;}',
      '.nda-harness-md h2{font-size:14px;font-weight:600;}',
      '.nda-harness-md h3{font-size:13px;font-weight:600;}',
      '.nda-harness-md p{margin:0;}',
      '.nda-harness-md ul,.nda-harness-md ol{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:2px;}',
      '.nda-harness-md code{padding:0 3px;border-radius:4px;font-size:12px;',
      'background:var(--dsw-alias-bg-layer-2);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}',
      '.nda-harness-md pre{margin:0;padding:8px 10px;border-radius:8px;overflow-x:auto;',
      'background:var(--dsw-alias-bg-layer-2);}',
      '.nda-harness-md pre code{padding:0;background:transparent;}',
      '.nda-harness-md blockquote{margin:0;padding:2px 0 2px 10px;',
      'border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);}',
      '.nda-harness-md table{border-collapse:collapse;width:100%;display:block;overflow-x:auto;font-size:12px;}',
      '.nda-harness-md th,.nda-harness-md td{border:1px solid var(--dsw-alias-border-l1);padding:3px 6px;',
      'text-align:left;vertical-align:top;}',
      '.nda-harness-md th{background:var(--dsw-alias-bg-layer-2);font-weight:600;}',
      '.nda-harness-md a{color:var(--dsw-alias-brand-primary);}',
      '.nda-harness-md hr{width:100%;height:1px;border:0;background:var(--dsw-alias-border-l1);}',
      /* header View */
      '.nda-harness-view{display:flex;flex-direction:column;height:100%;overflow:auto;isolation:isolate;',
      'color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;}',
      '.nda-harness-view-inner{display:flex;flex-direction:column;gap:12px;width:100%;max-width:880px;',
      'margin:0 auto;padding:20px 24px 32px;}',
      '.nda-harness-view-head{display:flex;align-items:flex-start;gap:12px;}',
      '.nda-harness-view-headtext{display:flex;flex-direction:column;gap:2px;flex:1 1 auto;min-width:0;}',
      '.nda-harness-refresh{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;',
      'min-height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;',
      'background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;',
      'cursor:pointer;touch-action:manipulation;',
      'transition:background-color 200ms ease,border-color 200ms ease;}',
      '@media (hover:hover){.nda-harness-refresh:hover:not(:disabled){',
      'background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));}}',
      '.nda-harness-refresh:focus-visible{outline:2px solid ',
      'var(--dsw-alias-focus-ring,var(--dsw-alias-brand-primary));outline-offset:-2px;}',
      '.nda-harness-refresh:disabled{opacity:0.6;cursor:default;}',
      '@media (prefers-reduced-motion: reduce){.nda-harness-refresh{transition:none;}}',
      '@media (prefers-reduced-motion: no-preference){',
      '.nda-harness-spin{animation:nda-harness-rotate 900ms linear infinite;transform-origin:50% 50%;}',
      '@keyframes nda-harness-rotate{to{transform:rotate(360deg)}}}',
      '.nda-harness-view-title{font-size:17px;font-weight:600;line-height:24px;}',
      '.nda-harness-group-head{display:flex;align-items:baseline;gap:8px;padding:10px 2px 2px;',
      'font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;',
      'color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.nda-harness-card{display:flex;align-items:center;gap:10px;width:100%;min-height:36px;',
      'padding:7px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;',
      'background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;',
      'line-height:20px;text-align:left;cursor:pointer;touch-action:manipulation;}',
      '.nda-harness-card:active{border-color:var(--dsw-alias-border-l2);}',
      '.nda-harness-card .nda-harness-status{flex:0 0 auto;text-align:right;}',
      /* Secondary cells: fixed position, quiet ink, never the flexible one. */
      '.nda-harness-cell{flex:0 0 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
      'font-size:11px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));}',
      '.nda-harness-cell-spec{max-width:22ch;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}',
      '.nda-harness-cell-stage{max-width:14ch;}',
      '.nda-harness-cell-labels{display:flex;gap:4px;}',
      /* Below ~560px the metadata columns would squeeze the title to nothing,
         so they drop in reverse order of importance rather than wrapping. */
      '@container (max-width: 700px){.nda-harness-cell-labels{display:none;}}',
      '@container (max-width: 600px){.nda-harness-cell-stage{display:none;}}',
      '@container (max-width: 480px){.nda-harness-cell-spec{display:none;}}',
      '@media (hover:hover){.nda-harness-card:hover{',
      'background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));}}',
      '.nda-harness-card:focus-visible{outline:2px solid ',
      'var(--dsw-alias-focus-ring,var(--dsw-alias-brand-primary));outline-offset:-2px;}',
      '.nda-harness-card-title{flex:1 1 auto;min-width:6ch;overflow:hidden;',
      'text-overflow:ellipsis;white-space:nowrap;}',
      '.nda-harness-cards{display:flex;flex-direction:column;gap:4px;margin:0;padding:0;',
      'list-style:none;container-type:inline-size;}',
      '.nda-harness-cards > li{display:block;}',
      '.nda-harness-skeleton{display:flex;align-items:center;gap:10px;min-height:36px;',
      'padding:7px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;}',
      '.nda-harness-shimmer{border-radius:4px;background:var(--dsw-alias-bg-layer-2);}',
      '@media (prefers-reduced-motion: no-preference){',
      '.nda-harness-shimmer{animation:nda-harness-pulse 1.4s ease-in-out infinite;}',
      '@keyframes nda-harness-pulse{0%,100%{opacity:1}50%{opacity:0.45}}}',
      '.nda-harness-card{transition:background-color 200ms ease,border-color 200ms ease;}',
      '@media (prefers-reduced-motion: reduce){.nda-harness-card{transition:none;}}',
      '.nda-harness-empty{display:flex;flex-direction:column;gap:4px;padding:24px 12px;',
      'border:1px dashed var(--dsw-alias-border-l1);border-radius:10px;text-align:center;}',
      '.nda-harness-empty-title{font-weight:600;}',
      '.nda-harness-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;',
      'overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;}',
      '.nda-harness-count{padding:0 5px;border-radius:999px;font-size:10px;line-height:15px;',
      'font-weight:500;background:var(--dsw-alias-bg-layer-2);',
      'color:var(--dsw-alias-label-secondary);}',
      '.nda-harness-pick{display:flex;flex-direction:column;gap:2px;}',
      '.nda-harness-pick-row{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;',
      'padding:0 8px;border:0;border-radius:8px;background:transparent;',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;',
      'text-align:left;cursor:pointer;}',
      '@media (hover:hover){.nda-harness-pick-row:hover{',
      'background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2));}}',
      '.nda-harness-pick-row:focus-visible{outline:2px solid ',
      'var(--dsw-alias-focus-ring,var(--dsw-alias-brand-primary));outline-offset:-2px;}',
    ].join('')

    /* ---------------------------------------------------------------- paths */

    /** Mirror the right sidebar's Session file address so its preview claims it. */
    function sessionFileAddress(sessionId, path) {
      const encode = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
      const normalized = path.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      const segments = normalized.split('/').map(encode).join('/')
      return 'dsh-resource://file/session/' + encode(sessionId) + '/' + segments
    }

    /** The Host half names its cache by a digest of the workspace root. */
    async function cachePath(home, root) {
      const bytes = new TextEncoder().encode(root)
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const hex = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
      return home + '/.nda-harness/dsh-sdd/' + hex.slice(0, 32) + '.json'
    }

    /* -------------------------------------------------------------- parsing */

    /**
     * Read `key: value` header lines and `| key | value |` table rows.
     * Spec and task headers are untrusted text: values are display-only.
     */
    function headerFields(text) {
      const fields = {}
      for (const raw of text.split('\n')) {
        const line = raw.trim()
        if (!line) continue
        let key, value
        if (line.startsWith('|')) {
          const cells = line.split('|').slice(1).map(cell => cell.trim())
          if (cells.length < 2) continue
          key = cells[0]
          value = cells[1]
        } else {
          const stripped = line.replace(/^[-*]\s+/, '').replace(/^#+\s*/, '')
          const colon = stripped.indexOf(':')
          if (colon < 0) continue
          key = stripped.slice(0, colon)
          value = stripped.slice(colon + 1)
        }
        key = key.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
        value = value.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim()
        if (!key || key.length > 40 || key in fields) continue
        fields[key] = value
      }
      return fields
    }

    function parseSpec(path, text) {
      const header = text.split('\n').slice(0, HEADER_LINES).join('\n')
      const fields = headerFields(header)
      // Only the primary line may name the issue; a trailing "related issue"
      // clause names other issues and must not become the mapping.
      const line = fields['feature issue'] || fields['primary issue'] || ''
      const match = ISSUE_URL.exec(line.split(/\brelated\b/i)[0])
      const updated = fields['issue updated at'] || ''
      const fingerprint = SHA256.exec(fields['issue body sha-256'] || '')
      const heading = /^#\s+(.+)$/m.exec(header)
      const slash = path.lastIndexOf('/')
      const branch = fields['spec branch'] || ''
      const title = heading ? heading[1].trim() : ''
      return {
        path,
        dir: path.slice(0, slash),
        file: path.slice(slash + 1),
        title: title && !title.startsWith('<') ? title : path.slice(slash + 1).replace(/\.md$/i, ''),
        repo: match ? match[1].toLowerCase() : null,
        number: match ? Number(match[2]) : null,
        branch: branch && !branch.startsWith('<') ? branch : '',
        updatedAt: DATE.test(updated) ? updated : '',
        fingerprint: fingerprint ? fingerprint[0] : '',
      }
    }

    /** A task record's spec path is repository-relative; rebase it onto its root. */
    function resolveSpecPath(prefix, value) {
      const raw = (value || '').trim()
      if (!raw || raw.startsWith('<') || raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return ''
      const relative = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
      if (!prefix) return relative
      return relative === prefix || relative.startsWith(prefix + '/')
        ? relative
        : prefix + '/' + relative
    }

    function parseTask(path, text, prefix) {
      const fields = headerFields(text.split('\n').slice(0, TASK_LINES).join('\n'))
      const match = ISSUE_URL.exec(fields.issue || '')
      const type = (fields.type || '').toLowerCase()
      const stage = (fields.stage || '').toLowerCase()
      const spec = resolveSpecPath(prefix, fields.spec)
      const next = fields['next action'] || ''
      const usable = value => value && !value.startsWith('<')
      if (!match && !spec && !usable(stage)) return null
      const slash = path.lastIndexOf('/')
      return {
        path,
        file: path.slice(slash + 1),
        root: prefix,
        repo: match ? match[1].toLowerCase() : null,
        number: match ? Number(match[2]) : null,
        type: type === 'bugfix' ? 'bugfix' : type === 'feature' ? 'feature' : '',
        // Keep any usable stage token, including names this build does not
        // know yet. Allowing only the legacy pair silently erased the stage of
        // every current record, so the row showed no stage at all and the
        // status fell through to "no spec".
        stage: usable(stage) && /^[a-z][a-z0-9_]{0,40}$/.test(stage) ? stage : '',
        spec,
        next: usable(next) ? next : '',
      }
    }

    function parseLocalTask(path, text, prefix, runs, scheduler, integration) {
      let state
      try {
        state = JSON.parse(text)
      } catch {
        return null
      }
      if (!state || (state.schema_version !== 1 && state.schema_version !== 2) || typeof state.task_id !== 'string') return null
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(state.task_id)) return null
      const identifier = prefix ? prefix + '/' + state.task_id : state.task_id
      const hasSpec = typeof state.spec_digest === 'string' && state.spec_digest.length > 0
      const issue = ISSUE_URL.exec(typeof state.issue_url === 'string' ? state.issue_url : '')
      const view = taskView(prefix, state.task_id, state, runs, scheduler)
      return {
        path,
        file: state.task_id,
        root: prefix,
        local: true,
        localKey: 'local:' + identifier,
        id: state.task_id,
        repo: issue ? issue[1].toLowerCase() : '',
        number: issue ? Number(issue[2]) : null,
        url: issue ? state.issue_url : '',
        title: typeof state.intent_title === 'string' && state.intent_title ? state.intent_title : state.task_id,
        mode: state.workflow_mode === 'autonomous' ? 'autonomous' : 'strict',
        type: state.task_type === 'bugfix' ? 'bugfix' : 'feature',
        stage: typeof state.stage === 'string' ? state.stage : '',
        revision: view.revision,
        level: view.level,
        reasons: view.reasons,
        assignments: view.assignments,
        blockers: view.blockers,
        summary: view.summary,
        retry: view.retry,
        retryStatus: view.retryStatus,
        quota: view.quota,
        fallback: view.fallback,
        checkouts: view.checkouts,
        integration: integration && typeof integration === 'object' ? integration : null,
        blocker: typeof state.blocker_reason === 'string' ? state.blocker_reason : '',
        updatedAt: Number.isFinite(state.updated_at) ? new Date(state.updated_at * 1000).toISOString() : '',
        spec: hasSpec ? joinPath(prefix, TASK_DIR + '/' + state.task_id + '/spec.md') : '',
        next: typeof state.pending_governance === 'string' ? state.pending_governance : '',
      }
    }

    function normalizeLevel(value) {
      return value === 'L0' ? 'L0' : 'L2'
    }

    function taskView(root, taskId, state, runs, scheduler) {
      const source = state && typeof state === 'object' ? state : {}
      const stored = source.level
      const reasons = []
      if (stored == null || stored === '' || stored === 'L1' || stored !== normalizeLevel(stored)) {
        reasons.push('full_sdd')
      }
      if (stored === 'L1') reasons.push('l1_disabled')
      const assignments = []
      if (source.orchestrator) assignments.push({ role: 'orchestrator', actor: source.orchestrator })
      if (source.spec_author) assignments.push({ role: 'spec-author', actor: source.spec_author })
      if (source.implementer) assignments.push({ role: 'implementer', actor: source.implementer })
      for (const actor of source.spec_reviewers || []) assignments.push({ role: 'spec-reviewer', actor })
      for (const actor of source.implementation_reviewers || []) {
        assignments.push({ role: 'implementation-reviewer', actor })
      }
      const blockers = typeof source.blocker_reason === 'string' && source.blocker_reason
        ? [source.blocker_reason] : []
      const records = Array.isArray(runs && runs.records) ? runs.records : []
      const retry = records.reduce((max, record) => Math.max(max, Number(record && record.retry) || 0), Number(source.retry) || 0)
      const summary = typeof source.intent_title === 'string' && source.intent_title
        ? source.intent_title
        : (typeof source.summary === 'string' ? source.summary : (taskId || source.task_id || ''))
      return {
        root: root || '',
        taskId: taskId || source.task_id || '',
        revision: Number.isInteger(source.revision) ? source.revision : 0,
        level: normalizeLevel(stored),
        reasons,
        stage: typeof source.stage === 'string' ? source.stage : '',
        assignments,
        blockers,
        summary,
        retry,
        retryStatus: retry > 0 ? 'retrying' : 'idle',
        quota: scheduler && scheduler.quota ? scheduler.quota : { usedBytes: 0, remainingBytes: 0, budgetBytes: 0 },
        fallback: scheduler && scheduler.fallback ? scheduler.fallback : { mode: 'sequential', reason: 'parallel_write_locked' },
        checkouts: scheduler && Array.isArray(scheduler.checkouts) ? scheduler.checkouts : [],
      }
    }

    function staleWrite(view, expectedRevision) {
      return !view || expectedRevision !== view.revision
    }

    function issueKey(repo, number) {
      return repo && number != null ? String(repo).toLowerCase() + '#' + number : null
    }

    function joinPath(prefix, path) {
      return prefix ? prefix + '/' + path : path
    }

    /* ------------------------------------------------------- markdown render */

    function inline(text, keyBase) {
      // Ordered so code spans win over emphasis inside them.
      const pattern = /(`[^`]+`)|(\[[^\]]+\]\([^)\s]+\))|(\*\*[^*]+\*\*)|(\*[^*]+\*|_[^_]+_)/
      const out = []
      let rest = String(text)
      let index = 0
      while (rest) {
        const match = pattern.exec(rest)
        if (!match) {
          out.push(rest)
          break
        }
        if (match.index > 0) out.push(rest.slice(0, match.index))
        const token = match[0]
        const key = keyBase + '-' + index++
        if (token.startsWith('`')) {
          out.push(h('code', { key }, token.slice(1, -1)))
        } else if (token.startsWith('[')) {
          const split = token.indexOf('](')
          const label = token.slice(1, split)
          const href = token.slice(split + 2, -1)
          out.push(
            /^https?:\/\//i.test(href)
              ? h('a', { key, href, target: '_blank', rel: 'noopener noreferrer' }, label)
              : label,
          )
        } else if (token.startsWith('**')) {
          out.push(h('strong', { key }, token.slice(2, -2)))
        } else {
          out.push(h('em', { key }, token.slice(1, -1)))
        }
        rest = rest.slice(match.index + token.length)
      }
      return out
    }

    function splitRow(line) {
      return line
        .trim()
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map(cell => cell.trim())
    }

    /**
     * Render a bounded subset of Markdown: headings, paragraphs, lists, fenced
     * code, tables, blockquotes and rules. Raw HTML is dropped rather than
     * rendered, and only http(s) links are linked.
     */
    function renderMarkdown(source) {
      const lines = String(source).split('\n')
      const out = []
      let index = 0
      let key = 0
      const next = () => 'md-' + key++

      while (index < lines.length) {
        const line = lines[index]

        if (!line.trim()) {
          index += 1
          continue
        }
        if (/^```/.test(line.trim())) {
          const body = []
          index += 1
          while (index < lines.length && !/^```/.test(lines[index].trim())) {
            body.push(lines[index])
            index += 1
          }
          index += 1
          out.push(h('pre', { key: next() }, h('code', null, body.join('\n'))))
          continue
        }
        if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          out.push(h('hr', { key: next() }))
          index += 1
          continue
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading) {
          const level = Math.min(3, heading[1].length)
          const id = next()
          out.push(h('h' + level, { key: id }, ...inline(heading[2], id)))
          index += 1
          continue
        }
        // A table needs a delimiter row directly under its header.
        if (line.trim().startsWith('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[index + 1] || '')) {
          const header = splitRow(line)
          index += 2
          const body = []
          while (index < lines.length && lines[index].trim().startsWith('|')) {
            body.push(splitRow(lines[index]))
            index += 1
          }
          const id = next()
          out.push(
            h(
              'table',
              { key: id },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  ...header.map((cell, column) =>
                    h('th', { key: id + '-h' + column }, ...inline(cell, id + '-h' + column)),
                  ),
                ),
              ),
              h(
                'tbody',
                null,
                ...body.map((row, rowIndex) =>
                  h(
                    'tr',
                    { key: id + '-r' + rowIndex },
                    ...row.map((cell, column) =>
                      h('td', { key: id + '-c' + column }, ...inline(cell, id + '-c' + rowIndex + column)),
                    ),
                  ),
                ),
              ),
            ),
          )
          continue
        }
        const bullet = /^\s*[-*+]\s+/.test(line)
        const ordered = /^\s*\d+[.)]\s+/.test(line)
        if (bullet || ordered) {
          const items = []
          const test = bullet ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/
          while (index < lines.length && test.test(lines[index])) {
            items.push(lines[index].replace(test, ''))
            index += 1
          }
          const id = next()
          out.push(
            h(
              bullet ? 'ul' : 'ol',
              { key: id },
              ...items.map((item, position) =>
                h('li', { key: id + '-' + position }, ...inline(item, id + '-' + position)),
              ),
            ),
          )
          continue
        }
        if (/^\s*>\s?/.test(line)) {
          const quote = []
          while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
            quote.push(lines[index].replace(/^\s*>\s?/, ''))
            index += 1
          }
          const id = next()
          out.push(h('blockquote', { key: id }, ...inline(quote.join(' '), id)))
          continue
        }
        const paragraph = []
        while (
          index < lines.length &&
          lines[index].trim() &&
          !/^(?:#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|\s*>)/.test(lines[index]) &&
          !lines[index].trim().startsWith('|')
        ) {
          paragraph.push(lines[index].trim())
          index += 1
        }
        if (paragraph.length) {
          const id = next()
          out.push(h('p', { key: id }, ...inline(paragraph.join(' '), id)))
          continue
        }
        index += 1
      }
      return out
    }

    /* ----------------------------------------------------------- file reads */

    async function readPage(api, sessionId, path, signal, limit) {
      try {
        const page = await api.read(sessionId, path, { offset: 1, limit }, signal)
        return page && page.ok ? { ok: true, text: page.value.text } : { ok: false, error: page && page.error }
      } catch (error) {
        return { ok: false, error }
      }
    }

    function isMissing(code) {
      return code === 'workspace-file/not-found' || code === 'workspace-file/not-directory'
    }

    async function listDir(api, sessionId, path, signal) {
      try {
        const listing = await api.list(sessionId, path, signal)
        if (listing && listing.ok) return { ok: true, entries: listing.value.entries || [] }
        const code = listing && listing.error ? listing.error.code : null
        return { ok: false, missing: isMissing(code) }
      } catch (error) {
        return { ok: false, missing: false }
      }
    }

    async function mapLimit(items, limit, run) {
      const out = new Array(items.length)
      let next = 0
      const worker = async () => {
        while (next < items.length) {
          const index = next++
          out[index] = await run(items[index], index)
        }
      }
      await Promise.all(new Array(Math.max(1, Math.min(limit, items.length))).fill(0).map(worker))
      return out
    }

    async function roots(api, sessionId, signal) {
      const found = [{ prefix: '' }]
      const children = await listDir(api, sessionId, '.', signal)
      if (!children.ok) return found
      const folders = children.entries
        .filter(entry => entry.type === 'directory' && !entry.name.startsWith('.'))
        .slice(0, MAX_ROOTS)
      for (const folder of folders) {
        if (signal.aborted) break
        const listed = await listDir(api, sessionId, folder.name, signal)
        if (!listed.ok) continue
        const names = new Set(listed.entries.map(entry => entry.name))
        if (!ROOT_HINTS.some(hint => names.has(hint))) continue
        found.push({ prefix: folder.name })
      }
      return found
    }

    /** Index the specs and task records of every repository in the workspace. */
    async function scanWorkspace(api, sessionId, signal) {
      const specs = []
      const tasks = []
      const localTasks = []
      const known = []
      const candidates = []
      const taskFiles = []
      const localFiles = []
      const schedulerByRoot = {}
      const integrationByRoot = {}
      for (const root of await roots(api, sessionId, signal)) {
        const schedulerPage = await readPage(api, sessionId, joinPath(root.prefix, '.nda-harness/scheduler.json'), signal, 200)
        if (schedulerPage && schedulerPage.ok && schedulerPage.text) {
          try { schedulerByRoot[root.prefix] = JSON.parse(schedulerPage.text) } catch { schedulerByRoot[root.prefix] = null }
        }
        const integrationPage = await readPage(api, sessionId, joinPath(root.prefix, '.nda-harness/integration/state.json'), signal, 400)
        if (integrationPage && integrationPage.ok && integrationPage.text) {
          try { integrationByRoot[root.prefix] = JSON.parse(integrationPage.text) } catch { integrationByRoot[root.prefix] = null }
        }
        for (const dir of SPEC_DIRS) {
          if (candidates.length >= MAX_SPECS) break
          const dirPath = joinPath(root.prefix, dir)
          const listed = await listDir(api, sessionId, dirPath, signal)
          if (!listed.ok) continue
          known.push(dirPath)
          for (const entry of listed.entries) {
            if (entry.type === 'file' && /\.md$/i.test(entry.name)) {
              candidates.push({ path: dirPath + '/' + entry.name, root: root.prefix })
            }
          }
        }
        const taskDir = joinPath(root.prefix, TASK_DIR)
        const listed = await listDir(api, sessionId, taskDir, signal)
        if (!listed.ok) continue
        known.push(taskDir)
        for (const entry of listed.entries) {
          if (entry.type === 'file' && /\.md$/i.test(entry.name)) {
            taskFiles.push({ path: taskDir + '/' + entry.name, prefix: root.prefix })
          } else if (entry.type === 'directory' && !entry.name.startsWith('.')) {
            const taskPath = taskDir + '/' + entry.name
            known.push(taskPath)
            localFiles.push({ path: taskPath + '/state.json', prefix: root.prefix, runsPath: taskPath + '/assignment-runs.json' })
          }
        }
      }

      const wanted = candidates.slice(0, MAX_SPECS)
      const pages = await mapLimit(wanted, READ_CONCURRENCY, item =>
        readPage(api, sessionId, item.path, signal, HEADER_LINES),
      )
      if (signal.aborted) return { specs, tasks, known }
      const localPages = await mapLimit(localFiles, READ_CONCURRENCY, item =>
        readPage(api, sessionId, item.path, signal, 400),
      )
      const runPages = await mapLimit(localFiles, READ_CONCURRENCY, item =>
        item.runsPath ? readPage(api, sessionId, item.runsPath, signal, 200) : Promise.resolve(null),
      )
      localFiles.forEach((item, index) => {
        const page = localPages[index]
        if (!page || !page.ok) return
        let runs = null
        const runPage = runPages[index]
        if (runPage && runPage.ok && runPage.text) {
          try { runs = JSON.parse(runPage.text) } catch { runs = null }
        }
        const task = parseLocalTask(item.path, page.text, item.prefix, runs, schedulerByRoot[item.prefix], integrationByRoot[item.prefix])
        if (task) localTasks.push(task)
      })
      wanted.forEach((item, index) => {
        const page = pages[index]
        if (page && page.ok) specs.push({ ...parseSpec(item.path, page.text), root: item.root })
      })

      const taskPages = await mapLimit(taskFiles, READ_CONCURRENCY, item =>
        readPage(api, sessionId, item.path, signal, TASK_LINES),
      )
      if (signal.aborted) return { specs, tasks, known }
      taskFiles.forEach((item, index) => {
        const page = taskPages[index]
        if (!page || !page.ok) return
        const task = parseTask(item.path, page.text, item.prefix)
        if (task) tasks.push(task)
      })

      return { specs, tasks, localTasks, known }
    }

    /** The absolute cache path for a workspace root, or '' when unknown. */
    async function cachePathOf(remote, root) {
      const home = remote && remote.$host ? remote.$host.home : undefined
      if (!home || !root) return ''
      try {
        return await cachePath(home, root)
      } catch (error) {
        return ''
      }
    }

    /**
     * Follow one file. Unlike `watch`, which follows directories, this reports
     * every write to a single path, debounced, so the page reflects a Host
     * cache write about a second after it lands.
     */
    function watchFile(api, remote, sessionId, path, signal, onChange) {
      if (!remote || typeof remote.$stream !== 'function' || typeof api.changes !== 'function') return
      let timer = null
      const ping = () => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          Promise.resolve(onChange()).catch(() => {})
        }, WATCH_DEBOUNCE_MS)
      }
      signal.addEventListener(
        'abort',
        () => {
          if (timer !== null) clearTimeout(timer)
          timer = null
        },
        { once: true },
      )
      Promise.resolve()
        .then(async () => {
          const stream = remote.$stream({
            name: 'nda-harness cache',
            open: lifetime => api.changes(sessionId, path, lifetime),
            ended: () => new Error('nda-harness cache watch ended'),
          })
          const abort = () => stream.dispose()
          signal.addEventListener('abort', abort, { once: true })
          try {
            for await (const item of stream) {
              if (signal.aborted) return
              if (item && item.value && item.value.kind === 'ready') {
                if (typeof item.accept === 'function') item.accept()
              } else {
                ping()
              }
            }
          } finally {
            signal.removeEventListener('abort', abort)
            try {
              await stream.dispose()
            } catch (error) {
              /* the stream is already gone */
            }
          }
        })
        .catch(() => {})
    }

    /** Read the Host half's cache for this workspace, if it has been written. */
    async function readCache(api, remote, sessionId, root, signal) {
      const path = await cachePathOf(remote, root)
      if (!path) return { status: 'none' }
      const page = await readPage(api, sessionId, path, signal, CACHE_MAX_LINES)
      if (!page.ok) {
        return { status: isMissing(page.error && page.error.code) ? 'none' : 'unreadable' }
      }
      try {
        const data = JSON.parse(page.text)
        if (!data || data.version !== 1) return { status: 'none' }
        return { status: 'ready', data }
      } catch (error) {
        return { status: 'unreadable' }
      }
    }

    function watch(api, remote, sessionId, dirs, signal, onChange) {
      if (!remote || typeof remote.$stream !== 'function' || typeof api.changes !== 'function') return
      let timer = null
      const ping = () => {
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => {
          timer = null
          onChange()
        }, WATCH_DEBOUNCE_MS)
      }
      signal.addEventListener(
        'abort',
        () => {
          if (timer !== null) clearTimeout(timer)
          timer = null
        },
        { once: true },
      )
      for (const dir of dirs.slice(0, MAX_WATCHES)) {
        Promise.resolve()
          .then(async () => {
            const stream = remote.$stream({
              name: 'nda-harness ' + dir,
              open: lifetime => api.changes(sessionId, dir, lifetime),
              ended: () => new Error('nda-harness watch ended'),
            })
            const abort = () => stream.dispose()
            signal.addEventListener('abort', abort, { once: true })
            try {
              for await (const item of stream) {
                if (signal.aborted) return
                if (item && item.value && item.value.kind === 'ready') {
                  if (typeof item.accept === 'function') item.accept()
                } else {
                  ping()
                }
              }
            } finally {
              signal.removeEventListener('abort', abort)
              try {
                await stream.dispose()
              } catch (error) {
                /* the stream is already gone */
              }
            }
          })
          .catch(() => {})
      }
    }

    /* --------------------------------------------------------------- shapes */

    /** One issue row: the live issue when known, else the spec that names it. */
    function buildRows(cache, specs, tasks, localTasks = []) {
      const byKey = new Map()
      const add = row => {
        const existing = byKey.get(row.key)
        byKey.set(row.key, existing ? { ...existing, ...row } : row)
      }
      for (const issue of (cache && cache.issues) || []) {
        const key = issueKey(issue.repo, issue.number)
        if (!key) continue
        add({
          key,
          repo: issue.repo,
          number: issue.number,
          title: issue.title,
          url: issue.url,
          state: issue.state,
          updatedAt: issue.updatedAt,
          lastEditedAt: issue.lastEditedAt || '',
          closedAt: issue.closedAt,
          labels: issue.labels || [],
          specPr: issue.specPr || null,
          implementationPr: issue.implementationPr || null,
          live: true,
        })
      }
      for (const spec of specs) {
        const key = issueKey(spec.repo, spec.number)
        if (!key) continue
        const existing = byKey.get(key)
        if (existing) {
          existing.spec = existing.spec || spec
          continue
        }
        // Not assigned to the viewer: keep it out of the list, but retain the
        // spec so an assigned issue in another repo can still resolve it.
      }
      for (const task of tasks) {
        const key = issueKey(task.repo, task.number)
        if (!key) continue
        const existing = byKey.get(key)
        if (existing) existing.task = task
      }
      for (const local of localTasks) {
        const key = issueKey(local.repo, local.number) || local.localKey
        const existing = byKey.get(key)
        const localTask = { ...local, spec: local.spec }
        if (existing) {
          existing.localTask = localTask
          existing.task = existing.task || localTask
          existing.url = existing.url || local.url
          if (!existing.spec && local.spec) {
            existing.spec = { path: local.spec, file: 'spec.md', root: local.root, title: local.id }
          }
          continue
        }
        byKey.set(key, {
          key,
          local: !local.number,
          title: local.title,
          repo: local.repo || local.root || '',
          number: local.number,
          url: local.url,
          state: local.stage === 'completed' ? 'CLOSED' : 'OPEN',
          labels: [],
          spec: local.spec ? { path: local.spec, file: 'spec.md', root: local.root, title: local.id } : null,
          task: localTask,
          localTask,
        })
      }
      // Attach a spec to each row even when the row came from the cache only.
      for (const row of byKey.values()) {
        if (!row.spec) {
          row.spec = specs.find(spec => issueKey(spec.repo, spec.number) === row.key) || null
        }
        if (!row.task) {
          row.task = tasks.find(task => issueKey(task.repo, task.number) === row.key) || null
        }
      }
      return [...byKey.values()]
    }

    /** The one-word status a row shows, derived from the spec and its PRs. */
    function statusOf(row, t) {
      if (row.localTask && !row.specPr && !row.implementationPr) {
        const stage = row.localTask ? row.localTask.stage : ''
        // A local task's stage IS its status, so a record whose stage this
        // build does not know still reads as that stage rather than as the
        // untranslated `stage.<name>` key the translator falls back to.
        return {
          text: stageLabel(stage, t) || t('status.noSpec'),
          tone: stage === 'blocked' ? 'attention' : DONE_STAGES.has(stage) ? 'idle' : 'open',
          shape: DONE_STAGES.has(stage) ? 'done' : stage === 'blocked' ? 'attention'
            : stage === 'spec_review' || stage === 'implementation_review' ? 'review' : 'active',
        }
      }
      const spec = row.specPr
      const impl = row.implementationPr
      // A closed issue is finished, whatever its pull requests say. The PR
      // states below describe work in flight, so reading them first reported a
      // closed issue as still in progress: #60 is closed with a merged spec PR
      // and no implementation PR, which fell through to 'spec merged'. An
      // issue can also be closed without ever having an implementation PR,
      // so its own state is the authority once it is CLOSED.
      if (row.state === 'CLOSED') {
        return { text: t('status.closed'), tone: 'idle', shape: 'done' }
      }
      if (impl && impl.state === 'MERGED') return { text: t('status.done'), tone: 'idle', shape: 'done' }
      if (impl && impl.state === 'OPEN') {
        if (impl.checks === 'FAILURE' || impl.checks === 'ERROR') {
          return { text: t('checks.FAILURE'), tone: 'failed', shape: 'failed' }
        }
        if (impl.reviewDecision === 'CHANGES_REQUESTED') {
          return { text: t('review.CHANGES_REQUESTED'), tone: 'attention', shape: 'attention' }
        }
        return { text: t('status.implementing'), tone: 'open', shape: 'active' }
      }
      if (spec) {
        if (spec.state === 'MERGED') return { text: t('status.specMerged'), tone: 'open', shape: 'active' }
        if (spec.state === 'OPEN') {
          if (spec.reviewDecision === 'CHANGES_REQUESTED') {
            return { text: t('review.CHANGES_REQUESTED'), tone: 'attention', shape: 'attention' }
          }
          if (spec.reviewDecision === 'APPROVED') {
            return { text: t('status.specApproved'), tone: 'open', shape: 'approved' }
          }
          return { text: t('status.specReview'), tone: 'open', shape: 'review' }
        }
      }
      if (row.spec) return { text: t('status.specDraft'), tone: 'open', shape: 'draft' }
      return { text: t('status.noSpec'), tone: 'attention', shape: 'attention' }
    }

    /**
     * A stage's own words. `t` falls back to the key it was given, so asking it
     * for an unknown stage printed `stage.triage` — and for a record with no
     * stage, the bare `stage.` — straight into the row. A stage this build does
     * not know is shown as its own readable text instead.
     */
    function stageLabel(stage, t) {
      if (!stage) return ''
      const label = t('stage.' + stage)
      if (label && label !== 'stage.' + stage) return label
      return stage.replace(/_/g, ' ').replace(/^./, first => first.toUpperCase())
    }

    function badgeOf(row) {
      if (row.number != null) return '#' + row.number
      return row.localTask ? row.localTask.mode : 'local'
    }

    function rowAria(row, t, status) {
      const title = row.title || row.key
      if (row.number != null) {
        return t('aria.openIssue', { number: row.number }) + ' — ' + title + ' — ' + status.text
      }
      return t('aria.openLocal', {
        mode: row.localTask ? row.localTask.mode : 'local',
        title,
        status: status.text,
      })
    }

    /** Local clock time of a fetch, as the reader's own locale spells it. */
    function clockOf(iso) {
      const when = Date.parse(iso || '')
      if (!Number.isFinite(when)) return ''
      try {
        return new Date(when).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      } catch (error) {
        return new Date(when).toISOString().slice(11, 16)
      }
    }

    /** One freshness line: the fetch time, plus how long ago once it is not recent. */
    function freshnessOf(iso, t) {
      const time = clockOf(iso)
      if (!time) return ''
      const age = ageOf(iso)
      const stale = Date.now() - Date.parse(iso) > 6 * 60000
      return stale && age ? t('note.asOfStale', { time, age }) : t('note.asOf', { time })
    }

    /**
     * Status glyph: a distinct SHAPE per state, not only a colour, so the state
     * survives a colour-vision deficiency and a greyscale display. The visible
     * status text beside it carries the meaning, so this is decorative.
     */
    function StatusGlyph(props) {
      const shape = props.shape || 'draft'
      const common = {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        'aria-hidden': true,
        focusable: false,
        className: 'nda-harness-glyph nda-harness-glyph-' + (props.tone || 'idle'),
      }
      if (shape === 'done') {
        // Filled circle with a check: finished.
        return h(
          'svg',
          common,
          h('circle', { cx: 8, cy: 8, r: 7, fill: 'currentColor', opacity: 0.18 }),
          h('path', {
            d: 'M4.5 8.2l2.3 2.3L11.5 5.8',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        )
      }
      if (shape === 'failed') {
        // Square with a cross: a failure is visually heavier than a circle.
        return h(
          'svg',
          common,
          h('rect', { x: 1.5, y: 1.5, width: 13, height: 13, rx: 3, fill: 'currentColor', opacity: 0.18 }),
          h('path', {
            d: 'M5.5 5.5l5 5M10.5 5.5l-5 5',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
          }),
        )
      }
      if (shape === 'attention') {
        // Triangle: needs a human.
        return h(
          'svg',
          common,
          h('path', {
            d: 'M8 1.8l6.2 11.4H1.8z',
            fill: 'currentColor',
            opacity: 0.18,
          }),
          h('path', {
            d: 'M8 5.6v3.2M8 11.2v.1',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
          }),
        )
      }
      if (shape === 'approved') {
        // Ring with a check: approved but not yet finished.
        return h(
          'svg',
          common,
          h('circle', { cx: 8, cy: 8, r: 6.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }),
          h('path', {
            d: 'M5.2 8.2l2 2L10.9 6',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        )
      }
      if (shape === 'review' || shape === 'active') {
        // Half-filled ring: in progress.
        return h(
          'svg',
          common,
          h('circle', { cx: 8, cy: 8, r: 6.2, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }),
          h('path', { d: 'M8 1.8a6.2 6.2 0 0 1 0 12.4z', fill: 'currentColor' }),
        )
      }
      // Draft: an empty ring, the quietest state.
      return h(
        'svg',
        common,
        h('circle', {
          cx: 8,
          cy: 8,
          r: 6.2,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeDasharray: '2.6 2.2',
        }),
      )
    }

    /** Refresh glyph; spins only while a refresh is actually in flight. */
    function RefreshGlyph(props) {
      return h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 13,
          height: 13,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: false,
          className: props.busy ? 'nda-harness-spin' : undefined,
        },
        h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9' }),
        h('path', { d: 'M13.7 2.6v3.2h-3.2' }),
      )
    }

    function ageOf(iso) {
      const when = Date.parse(iso || '')
      if (!Number.isFinite(when)) return ''
      const minutes = Math.max(0, Math.round((Date.now() - when) / 60000))
      if (minutes < 1) return 'less than a minute'
      if (minutes < 60) return minutes + ' min'
      const hours = Math.round(minutes / 60)
      if (hours < 24) return hours + ' h'
      return Math.round(hours / 24) + ' d'
    }

    return {
      inject: ['slots', 'remote', 'remote.workspaceFiles'],
      apply(ctx) {
        const locale = ctx.get('locale')
        if (locale && typeof locale.register === 'function') {
          ctx.effect(() => locale.register(NS, { en, vi }), 'nda-harness: dictionaries')
        }
        const bind = locale && typeof locale.bind === 'function' ? locale.bind(NS) : null
        const t = (key, values) => {
          const template = (bind ? bind(key) : null) || en[key] || key
          return values
            ? String(template).replace(/\{(\w+)\}/g, (all, name) =>
                name in values ? String(values[name]) : all,
              )
            : template
        }

        function files() {
          const scoped = ctx.get('remote.workspaceFiles')
          if (scoped && typeof scoped.read === 'function') return scoped
          const remote = ctx.get('remote')
          if (remote && remote.workspaceFiles && typeof remote.workspaceFiles.read === 'function') {
            return remote.workspaceFiles
          }
          return null
        }

        /**
         * The session command bus, the page's only route to the Host half.
         *
         * A Remote namespace is a service of its own, named `remote.commands`,
         * and Cordis refuses `remote.commands` through the `remote` proxy to a
         * plugin that does not inject that exact name — the read throws
         * `cannot get property "remote.commands" without inject` rather than
         * returning undefined. `ctx.get` is the unchecked read, so it is tried
         * first and the proxy walk only serves a composition that injected the
         * namespace. Reading it per call, never at apply time, lets a Host
         * reconnect remount the namespace without leaving a dead reference.
         */
        function commandBus() {
          const scoped = ctx.get('remote.commands')
          if (scoped && typeof scoped.execute === 'function') return scoped
          try {
            const remote = ctx.get('remote')
            if (remote && remote.commands && typeof remote.commands.execute === 'function') {
              return remote.commands
            }
          } catch (error) {
            /* not injected in this composition: the unchecked read above decides */
          }
          return null
        }

        /** One scan per Session, shared by the panel and every detail tab. */
        const scans = new Map()
        function useWorkspace(sessionId, tick) {
          const [state, setState] = React.useState({ status: 'loading' })
          React.useEffect(() => {
            const controller = new AbortController()
            let alive = true
            const api = files()
            if (!api) {
              setState({ status: 'unavailable' })
              return () => controller.abort()
            }
            const remote = ctx.get('remote')
            Promise.resolve()
              .then(async () => {
                const scan = await scanWorkspace(api, sessionId, controller.signal)
                if (!alive || controller.signal.aborted) return
                const root = await resolveRoot(api, sessionId, controller.signal)
                const path = await cachePathOf(remote, root)
                const cache = await readCache(api, remote, sessionId, root, controller.signal)
                if (!alive || controller.signal.aborted) return
                setState({ status: 'ready', ...scan, cache })
                scans.set(sessionId, { ...scan, cache })
                // Spec and task files: a change re-reads the checkout.
                watch(api, remote, sessionId, scan.known, controller.signal, () => setState(s => ({ ...s })))
                // The Host's cache: a write must reach this page at once, because
                // the page cannot ask the Host to re-query GitHub itself.
                if (path) {
                  watchFile(api, remote, sessionId, path, controller.signal, async () => {
                    const next = await readCache(api, remote, sessionId, root, controller.signal)
                    if (!alive || controller.signal.aborted) return
                    setState(current =>
                      current.status === 'ready' ? { ...current, cache: next } : current,
                    )
                  })
                }
              })
              .catch(() => {
                if (alive) setState({ status: 'failed' })
              })
            return () => {
              alive = false
              controller.abort()
            }
          }, [sessionId, tick])
          return state
        }

        /** The workspace root, taken from any file the Host could resolve. */
        async function resolveRoot(api, sessionId, signal) {
          // `stat` resolves regular files only — it refuses a directory with
          // `not-regular-file` — so the root is derived from a file inside it:
          // an entry's absolute path minus its own workspace-relative path.
          // A workspace that is a parent folder of repositories may hold no
          // top-level file at all, so one child level is searched too.
          const fromDir = async prefix => {
            const listed = await listDir(api, sessionId, prefix || '.', signal)
            if (!listed.ok) return { root: '', dirs: [] }
            const dirs = []
            for (const entry of listed.entries) {
              if (signal.aborted) break
              if (entry.type === 'directory') {
                if (!entry.name.startsWith('.')) dirs.push(joinPath(prefix, entry.name))
                continue
              }
              if (entry.type !== 'file') continue
              const relative = joinPath(prefix, entry.name)
              try {
                const stat = await api.stat(sessionId, relative, signal)
                const absolute = stat && stat.ok && stat.value ? stat.value.absolutePath : ''
                if (!absolute) continue
                const suffix = '/' + relative
                if (absolute.endsWith(suffix)) return { root: absolute.slice(0, -suffix.length), dirs }
              } catch (error) {
                continue
              }
            }
            return { root: '', dirs }
          }

          const top = await fromDir('')
          if (top.root) return top.root
          for (const dir of top.dirs.slice(0, MAX_ROOTS)) {
            if (signal.aborted) break
            const nested = await fromDir(dir)
            if (nested.root) return nested.root
          }
          return ''
        }

        function openIssue(sessionId, row, onFailure) {
          const sidebar = ctx.get('sidebarRight')
          if (!sidebar || typeof sidebar.openContent !== 'function') {
            onFailure(t('error.noViewer'))
            return false
          }
          try {
            sidebar.openContent(
              TAB_KIND,
              { repo: row.repo, number: row.number, sessionId, key: row.key },
              { key: row.key },
            )
            return true
          } catch (error) {
            onFailure(String(error))
            return false
          }
        }

        /* ------------------------------------------------------------ panel */

        function SddSection(props) {
          const { sessionId, dismissOverlay } = props
          const [tick, setTick] = React.useState(0)
          const [expanded, setExpanded] = React.useState(false)
          const [failure, setFailure] = React.useState(null)
          const state = useWorkspace(sessionId, tick)
          const style = React.useMemo(() => h('style', null, CSS), [])

          if (state.status === 'loading' || state.status === 'unavailable') return null

          const specs = state.specs || []
          const tasks = state.tasks || []
          const cache = state.cache && state.cache.status === 'ready' ? state.cache.data : null
          const rows = buildRows(cache, specs, tasks, state.localTasks || [])

          if (state.status === 'failed') {
            return h(
              'div',
              { className: 'nda-harness' },
              style,
              h('div', { className: 'nda-harness-note nda-harness-error', role: 'alert' }, t('error.read')),
            )
          }

          // Quiet in a workspace with no spec, no task record and no issue.
          if (!rows.length && !specs.length && !tasks.length) return null

          const open = rows.filter(row => row.state !== 'CLOSED')
          const done = rows.filter(row => row.state === 'CLOSED')
          const items = []

          const issueRow = row => {
            const status = statusOf(row, t)
            const badge = badgeOf(row)
            return h(
              'button',
              {
                key: row.key,
                type: 'button',
                className: 'nda-harness-row',
                title: badge + ' ' + (row.title || ''),
                'aria-label': rowAria(row, t, status),
                onClick: () => {
                  if (openIssue(sessionId, row, setFailure) && typeof dismissOverlay === 'function') {
                    dismissOverlay()
                  }
                },
              },
              h(StatusGlyph, { shape: status.shape, tone: status.tone }),
              h('span', { className: 'nda-harness-num' }, badge),
              h('span', { className: 'nda-harness-value' }, row.title || row.key),
              h('span', { className: 'nda-harness-status' }, status.text),
            )
          }

          const shown = expanded ? open : open.slice(0, MAX_ROWS)
          for (const row of shown) items.push(issueRow(row))
          if (open.length > MAX_ROWS) {
            items.push(
              h(
                'button',
                {
                  key: 'more',
                  type: 'button',
                  className: 'nda-harness-row nda-harness-note',
                  'aria-expanded': expanded,
                  onClick: () => setExpanded(value => !value),
                },
                expanded ? t('note.fewer') : t('note.more', { count: open.length - MAX_ROWS }),
              ),
            )
          }
          if (done.length) {
            items.push(h('div', { key: 'done-title', className: 'nda-harness-group' }, t('note.recentlyDone')))
            for (const row of done.slice(0, MAX_ROWS)) items.push(issueRow(row))
          }
          if (!open.length && !done.length) {
            items.push(h('div', { key: 'empty', className: 'nda-harness-note' }, t('note.noIssues')))
          }

          // One honest line about where the live data stands.
          const cacheState = state.cache ? state.cache.status : 'none'
          const localOnlyCache = !!cache && Array.isArray(cache.repos) && cache.repos.length > 0
            && !cache.repos.some(repo => repo.workflowMode !== 'autonomous')
          if (cacheState !== 'ready' || localOnlyCache) {
            if (!rows.some(row => row.local)) {
              items.push(
                h(
                  'div',
                  { key: 'cache', className: 'nda-harness-note' },
                  cacheState === 'none' ? t('note.noCache') : t('note.localOnly', { command: 'gh auth login' }),
                ),
              )
            } else {
              items.push(h('div', { key: 'cache', className: 'nda-harness-note' }, t('note.localTasks')))
            }
            if (cache && cache.failures && cache.failures.length) {
              items.push(
                h(
                  'div',
                  { key: 'fail', className: 'nda-harness-note nda-harness-warn' },
                  t('note.failures', { repos: cache.failures.map(f => f.repo).join(', ') }),
                ),
              )
            }
          } else {
            // Always state when GitHub was read: "is this current?" must be
            // answerable at a glance, not only once the data is badly stale.
            if (rows.some(row => row.local)) {
              items.push(h('div', { key: 'local-note', className: 'nda-harness-note' }, t('note.localTasks')))
            }
            const freshness = freshnessOf(cache.fetchedAt, t)
            if (freshness) items.push(h('div', { key: 'age', className: 'nda-harness-note' }, freshness))
            if (cache.failures && cache.failures.length) {
              items.push(
                h(
                  'div',
                  { key: 'fail', className: 'nda-harness-note nda-harness-warn' },
                  t('note.failures', { repos: cache.failures.map(f => f.repo).join(', ') }),
                ),
              )
            }
          }
          if (failure) {
            items.push(h('div', { key: 'failure', className: 'nda-harness-note nda-harness-error' }, failure))
          }

          const ov = cache && cache.openviking ? cache.openviking : { connection: 'missing_key', sourceCount: 0, sources: [] }
          items.push(h('div', { key: 'openviking', className: 'nda-harness-note' },
            t('panel.openviking') + ': ' + String(ov.connection || 'off') +
            (ov.reason ? ' (' + ov.reason + ')' : '')))
          items.push(h('div', { key: 'openviking-sources', className: 'nda-harness-note' },
            t('panel.sources') + ': ' + String(ov.sourceCount || 0) +
            (Array.isArray(ov.sources) && ov.sources.length ? ' ' + ov.sources.join(', ') : '')))
          items.push(h('div', { key: 'openviking-preview', className: 'nda-harness-note' },
            t('panel.capturePreview') + ': ' + String(ov.preview || '')))
          items.push(h('button', {
            key: 'openviking-reject',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_REJECT_COMMAND, [
                String((ov.candidate && ov.candidate.summary) || ov.preview || ''),
                String((ov.candidate && ov.candidate.user) || ov.captureUser || ''),
                String((ov.candidate && ov.candidate.project) || ov.captureProject || ''),
                String((ov.candidate && ov.candidate.peer) || ov.captureProject || ''),
                String((ov.candidate && ov.candidate.task) || ''),
                String((ov.candidate && ov.candidate.revision) || ''),
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureReject')))
          items.push(h('div', { key: 'openviking-capture-mode', className: 'nda-harness-note' },
            t('panel.captureMode') + ': ' + String(ov.captureMode || ov.capture || 'off')))
          items.push(h('button', {
            key: 'openviking-capture-mode-off',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_MODE_COMMAND, [
                String(ov.captureUser || ''),
                String(ov.captureProject || ''),
                'off',
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureMode') + ': off'))
          items.push(h('button', {
            key: 'openviking-capture-mode-explicit',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_MODE_COMMAND, [
                String(ov.captureUser || ''),
                String(ov.captureProject || ''),
                'explicit',
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureMode') + ': explicit'))
          items.push(h('div', { key: 'openviking-receipt', className: 'nda-harness-note' },
            t('panel.captureReceipt') + ': ' + String(ov.receipt || '')))
          items.push(h('div', { key: 'openviking-skill-hub', className: 'nda-harness-note' },
            t('panel.skillHub') + ': ' + String(ov.skillHub || 'off')))

          return h('div', { className: 'nda-harness' }, style, ...items)
        }

        /* ------------------------------------------------------- detail tab */

        function IssueTab(props) {
          const { useTabInfo } = props
          const { tab } = useTabInfo()
          const params = (tab && tab.navigation && tab.navigation.params) || {}
          const sessionId = params.sessionId || props.sessionId
          const [tick, setTick] = React.useState(0)
          const [specText, setSpecText] = React.useState(null)
          const [promoteReason, setPromoteReason] = React.useState('')
          const [conflictFailure, setConflictFailure] = React.useState(null)
          const [promoteFailure, setPromoteFailure] = React.useState(null)
          const state = useWorkspace(sessionId, tick)
          const style = React.useMemo(() => h('style', null, CSS), [])

          const cache = state.cache && state.cache.status === 'ready' ? state.cache.data : null
          const rows = React.useMemo(
            () => buildRows(cache, state.specs || [], state.tasks || [], state.localTasks || []),
            [cache, state.specs, state.tasks, state.localTasks],
          )
          // The sidebar guide opens this tab with no subject, so a tab without a
          // chosen issue lists them instead of reporting nothing.
          const [picked, setPicked] = React.useState(null)
          const key = picked || params.key || issueKey(params.repo, params.number)
          const row = rows.find(item => item.key === key) || null
          const specPath = row && row.spec ? row.spec.path : row && row.task ? row.task.spec : ''

          React.useEffect(() => {
            if (!specPath) {
              setSpecText(null)
              return undefined
            }
            const controller = new AbortController()
            const api = files()
            if (!api) return () => controller.abort()
            readPage(api, sessionId, specPath, controller.signal, SPEC_BODY_LINES)
              .then(page => {
                if (!controller.signal.aborted) setSpecText(page.ok ? page.text : '')
              })
              .catch(() => {})
            return () => controller.abort()
          }, [sessionId, specPath])

          if (state.status === 'loading') {
            return h('div', { className: 'nda-harness-tab' }, style, h('div', { className: 'nda-harness-note' }, '…'))
          }
          if (!row) {
            const choices = rows.filter(item => item.state !== 'CLOSED').concat(
              rows.filter(item => item.state === 'CLOSED'),
            )
            return h(
              'div',
              { className: 'nda-harness-tab' },
              style,
              h(
                'div',
                { className: 'nda-harness-head' },
                h('div', { className: 'nda-harness-title' }, t('pick.title')),
                h('div', { className: 'nda-harness-note' }, choices.length ? t('pick.hint') : t('pick.empty')),
              ),
              h(
                'div',
                { className: 'nda-harness-pick' },
                ...choices.map(item => {
                  const status = statusOf(item, t)
                  return h(
                    'button',
                    {
                      key: item.key,
                      type: 'button',
                      className: 'nda-harness-pick-row',
                      title: badgeOf(item) + ' ' + (item.title || ''),
                      'aria-label': rowAria(item, t, status),
                      'aria-label': t('aria.openIssue', { number: item.number }),
                      onClick: () => setPicked(item.key),
                    },
                    h(StatusGlyph, { shape: status.shape, tone: status.tone }),
                    h('span', { className: 'nda-harness-num' }, badgeOf(item)),
                    h('span', { className: 'nda-harness-value' }, item.title || item.key),
                    h('span', { className: 'nda-harness-status' }, status.text),
                  )
                }),
              ),
            )
          }

          const status = statusOf(row, t)
          const sections = []

          sections.push(
            h(
              'div',
              { key: 'head', className: 'nda-harness-head' },
              h('div', { className: 'nda-harness-title' }, row.title || key),
              h(
                'div',
                { className: 'nda-harness-meta' },
                h('span', { className: 'nda-harness-num' }, badgeOf(row)),
                h('span', null, row.repo || t('note.localRepo')),
                row.local ? null : (row.repo ? h(
                  'span',
                  { className: 'nda-harness-chip' },
                  row.state === 'CLOSED' ? t('state.closed') : t('state.open'),
                ) : null),
                !(row.state === 'CLOSED' && status.text === t('status.closed'))
                  ? h('span', { className: 'nda-harness-chip' }, status.text)
                  : null,
                ...(row.labels || []).map(label =>
                  h('span', { key: label, className: 'nda-harness-chip' }, label),
                ),
              ),
              h(
                'div',
                { className: 'nda-harness-actions' },
                row.url
                  ? h(
                      'a',
                      {
                        className: 'nda-harness-action',
                        href: row.url,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                      },
                      t('note.openOnGitHub'),
                    )
                  : null,
                picked
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'nda-harness-action',
                        onClick: () => setPicked(null),
                      },
                      t('pick.title'),
                    )
                  : null,
                specPath
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'nda-harness-action',
                        onClick: () => {
                          const sidebar = ctx.get('sidebarRight')
                          if (sidebar && typeof sidebar.openResource === 'function') {
                            sidebar.openResource(sessionFileAddress(sessionId, specPath))
                          }
                        },
                      },
                      t('note.openPreview'),
                    )
                  : null,
              ),
            ),
          )

          const prCard = (pr, label) =>
            h(
              'div',
              { key: label, className: 'nda-harness-panel' },
              h('div', { className: 'nda-harness-panel-title' }, label),
              h(
                'div',
                { className: 'nda-harness-line' },
                h('span', { className: 'nda-harness-line-key' }, '#' + pr.number),
                h(
                  'span',
                  { className: 'nda-harness-line-value' },
                  pr.url
                    ? h(
                        'a',
                        { href: pr.url, target: '_blank', rel: 'noopener noreferrer' },
                        pr.title || pr.branch,
                      )
                    : pr.title || pr.branch,
                ),
              ),
              h(
                'div',
                { className: 'nda-harness-meta' },
                h(
                  'span',
                  { className: 'nda-harness-chip' },
                  pr.draft ? t('state.draft') : pr.state === 'MERGED' ? t('status.done') : t('state.open'),
                ),
                pr.reviewDecision
                  ? h(
                      'span',
                      {
                        className:
                          'nda-harness-chip ' +
                          (pr.reviewDecision === 'APPROVED'
                            ? 'nda-harness-chip-ok'
                            : pr.reviewDecision === 'CHANGES_REQUESTED'
                              ? 'nda-harness-chip-warn'
                              : ''),
                      },
                      t('review.' + pr.reviewDecision),
                    )
                  : null,
                pr.checks
                  ? h(
                      'span',
                      {
                        className:
                          'nda-harness-chip ' +
                          (pr.checks === 'SUCCESS'
                            ? 'nda-harness-chip-ok'
                            : pr.checks === 'FAILURE' || pr.checks === 'ERROR'
                              ? 'nda-harness-chip-bad'
                              : ''),
                      },
                      t('checks.' + pr.checks) || pr.checks,
                    )
                  : null,
              ),
              (pr.reviewers || []).length
                ? h(
                    'div',
                    { className: 'nda-harness-line' },
                    h('span', { className: 'nda-harness-line-key' }, t('row.reviewers')),
                    h(
                      'span',
                      { className: 'nda-harness-line-value' },
                      pr.reviewers
                        .map(reviewer => reviewer.login + ' (' + (t('review.' + reviewer.state) || reviewer.state) + ')')
                        .join(', '),
                    ),
                  )
                : null,
            )

          if (row.specPr) sections.push(prCard(row.specPr, t('row.specPr')))
          if (row.implementationPr) sections.push(prCard(row.implementationPr, t('row.implPr')))

          if (row.task) {
            sections.push(
              h(
                'div',
                { key: 'task', className: 'nda-harness-panel' },
                h('div', { className: 'nda-harness-panel-title' }, t('row.stage')),
                h(
                  'div',
                  { className: 'nda-harness-line' },
                  h('span', { className: 'nda-harness-line-key' }, t('row.stage')),
                  h(
                    'span',
                    { className: 'nda-harness-line-value' },
                    stageLabel(row.task.stage, t) || '—',
                    row.task.type === 'bugfix'
                      ? h('span', { className: 'nda-harness-chip nda-harness-chip-warn' }, ' ' + t('type.bugfix'))
                      : null,
                  ),
                ),
                row.task.next
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, 'Next'),
                      h('span', { className: 'nda-harness-line-value' },
                        row.localTask
                          ? (t('governance.' + row.task.next) || row.task.next)
                          : row.task.next),
                    )
                  : null,
                row.localTask && row.localTask.summary
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.summary')),
                      h('span', { className: 'nda-harness-line-value' }, row.localTask.summary),
                    )
                  : null,
                row.localTask && Number.isInteger(row.localTask.revision)
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.revision')),
                      h('span', { className: 'nda-harness-line-value' }, String(row.localTask.revision)),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.retry')),
                      h('span', { className: 'nda-harness-line-value' },
                        String(row.localTask.retryStatus || 'idle') +
                        (Number.isInteger(row.localTask.retry) ? ' (' + row.localTask.retry + ')' : '')),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.level')),
                      h('span', { className: 'nda-harness-line-value' },
                        row.localTask.level === 'L0' ? 'L0' : t('level.fullSdd')),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.quota')),
                      h('span', { className: 'nda-harness-line-value' },
                        String((row.localTask.quota && row.localTask.quota.usedBytes) || 0) +
                        ' / ' +
                        String((row.localTask.quota && row.localTask.quota.budgetBytes) || 0)),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.fallback')),
                      h('span', { className: 'nda-harness-line-value' },
                        String((row.localTask.fallback && row.localTask.fallback.mode) || 'sequential') +
                        (row.localTask.fallback && row.localTask.fallback.reason
                          ? ' (' + row.localTask.fallback.reason + ')'
                          : '')),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.checkouts')),
                      h('span', { className: 'nda-harness-line-value' },
                        String(Array.isArray(row.localTask.checkouts) ? row.localTask.checkouts.length : 0)),
                    )
                  : null,
                row.localTask
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('input', {
                        type: 'text',
                        value: promoteReason,
                        placeholder: t('panel.promoteReason'),
                        'aria-label': t('panel.promoteReason'),
                        onChange: event => setPromoteReason(event.target.value),
                      }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'nda-harness-refresh',
                          onClick: async () => {
                            const bus = commandBus()
                            if (!bus) {
                              setPromoteFailure(t('refresh.unavailable'))
                              return
                            }
                            const reason = String(promoteReason || '').trim()
                            if (!reason) {
                              setPromoteFailure(t('panel.promoteReason'))
                              return
                            }
                            const result = await bus.execute(sessionId, '/' + FULL_SDD_COMMAND, [
                              row.localTask.id || row.localTask.file,
                              String(row.localTask.revision),
                              reason,
                            ])
                            if (!result || !result.ok || (result.value && result.value.result
                                && result.value.result.kind === 'error')) {
                              setPromoteFailure((result && result.value && result.value.result
                                && result.value.result.text) || t('refresh.failed', { reason: 'promote' }))
                              return
                            }
                            setPromoteFailure(null)
                            setTick(value => value + 1)
                          },
                        },
                        t('panel.promoteFullSdd'),
                      ),
                    )
                  : null,
                promoteFailure
                  ? h('div', { className: 'nda-harness-note nda-harness-error' }, promoteFailure)
                  : null,
                row.localTask && row.localTask.integration && row.localTask.integration.requires_accept
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('panel.conflict')),
                      h('span', { className: 'nda-harness-line-value' },
                        String(row.localTask.integration.revision) + ' ' + String(row.localTask.integration.proposal_digest || '')),
                      h('pre', { className: 'nda-harness-diff' },
                        t('panel.originalDiff') + '\n' + String(row.localTask.integration.original_diff || '')),
                      h('pre', { className: 'nda-harness-diff' },
                        t('panel.currentDiff') + '\n' + String(row.localTask.integration.current_diff || '')),
                      h('pre', { className: 'nda-harness-diff' },
                        t('panel.proposedMerge') + '\n' + String(row.localTask.integration.proposed_merge || row.localTask.integration.proposed_diff || '')),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'nda-harness-refresh',
                          onClick: async () => {
                            const bus = commandBus()
                            if (!bus) {
                              setConflictFailure(t('refresh.unavailable'))
                              return
                            }
                            const result = await bus.execute(sessionId, '/' + ACCEPT_CONFLICT_COMMAND, [
                              String(row.localTask.integration.revision),
                              String(row.localTask.integration.proposal_digest || ''),
                            ])
                            if (!result || !result.ok || (result.value && result.value.result
                                && result.value.result.kind === 'error')) {
                              setConflictFailure((result && result.value && result.value.result
                                && result.value.result.text) || t('refresh.failed', { reason: 'accept' }))
                              return
                            }
                            setConflictFailure(null)
                            setTick(value => value + 1)
                          },
                        },
                        t('panel.acceptConflict'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'nda-harness-refresh',
                          onClick: async () => {
                            const bus = commandBus()
                            if (!bus) {
                              setConflictFailure(t('refresh.unavailable'))
                              return
                            }
                            const result = await bus.execute(sessionId, '/' + REJECT_CONFLICT_COMMAND, [
                              String(row.localTask.integration.revision),
                              String(row.localTask.integration.proposal_digest || ''),
                            ])
                            if (!result || !result.ok || (result.value && result.value.result
                                && result.value.result.kind === 'error')) {
                              setConflictFailure((result && result.value && result.value.result
                                && result.value.result.text) || t('refresh.failed', { reason: 'reject' }))
                              return
                            }
                            setConflictFailure(null)
                            setTick(value => value + 1)
                          },
                        },
                        t('panel.rejectConflict'),
                      ),
                    )
                  : null,
                conflictFailure
                  ? h('div', { className: 'nda-harness-note nda-harness-error' }, conflictFailure)
                  : null,
                row.localTask && row.localTask.blocker
                  ? h(
                      'div',
                      { className: 'nda-harness-line' },
                      h('span', { className: 'nda-harness-line-key' }, t('row.blocker')),
                      h('span', { className: 'nda-harness-line-value' }, row.localTask.blocker),
                    )
                  : null,
              ),
            )
          }

          // Fingerprint drift. `updatedAt` moves when an issue is assigned,
          // labelled or commented on, none of which touch the title or body a
          // spec fingerprints — so only a real content edit counts here.
          if (row.spec && row.spec.updatedAt && row.lastEditedAt) {
            const recorded = Date.parse(row.spec.updatedAt)
            const edited = Date.parse(row.lastEditedAt)
            if (Number.isFinite(recorded) && Number.isFinite(edited) && edited > recorded + 60000) {
              sections.push(
                h(
                  'div',
                  { key: 'drift', className: 'nda-harness-note nda-harness-warn', role: 'status' },
                  t('note.drift', { time: clockOf(row.lastEditedAt) }),
                ),
              )
            }
          }

          if (!specPath) {
            sections.push(h('div', { key: 'nospec', className: 'nda-harness-note' },
              row.localTask ? t('note.specPending') : t('note.specMissing')))
          } else if (specText === null) {
            sections.push(h('div', { key: 'specload', className: 'nda-harness-note' }, '…'))
          } else if (specText === '') {
            sections.push(h('div', { key: 'specfail', className: 'nda-harness-note nda-harness-error' }, t('error.read')))
          } else {
            sections.push(
              h('div', { key: 'spec', className: 'nda-harness-md' }, ...renderMarkdown(specText)),
            )
          }

          return h('div', { className: 'nda-harness-tab' }, style, ...sections)
        }

        /* ------------------------------------------------------- header view */

        /**
         * The management surface: every assigned issue in this workspace, as a
         * full-width list beside Chat and Trajectory. Pressing one opens its
         * detail in the right sidebar, so this View stays the index and the
         * sidebar stays the detail.
         */
        function IssuesView(props) {
          const sessionId = props.sessionId
          const [tick, setTick] = React.useState(0)
          const [failure, setFailure] = React.useState(null)
          const [busy, setBusy] = React.useState(false)
          const state = useWorkspace(sessionId, tick)
          const style = React.useMemo(() => h('style', null, CSS), [])

          // The page cannot call the Host directly, so a manual refresh goes
          // through the session command bus and waits for the real read.
          const refresh = React.useCallback(async () => {
            const bus = commandBus()
            if (!bus) {
              setFailure(t('refresh.unavailable'))
              return
            }
            setBusy(true)
            setFailure(null)
            try {
              const result = await bus.execute(sessionId, '/' + REFRESH_COMMAND, [])
              if (!result || !result.ok) {
                const code = result && result.error ? result.error.code : ''
                setFailure(t('refresh.failed', { reason: code || t('refresh.unavailable') }))
              } else if (result.value === undefined) {
                // The Host resolved no such command: its half is not loaded.
                setFailure(t('refresh.failed', { reason: t('refresh.unavailable') }))
              } else if (result.value.result && result.value.result.kind === 'error') {
                setFailure(t('refresh.failed', { reason: result.value.result.text || '' }))
              }
              // The cache watch delivers the new data; this only re-reads now.
              setTick(value => value + 1)
            } catch (error) {
              setFailure(t('refresh.failed', { reason: String(error && error.message ? error.message : error) }))
            } finally {
              setBusy(false)
            }
          }, [sessionId])

          const cache = state.cache && state.cache.status === 'ready' ? state.cache.data : null
          const rows = React.useMemo(
            () => buildRows(cache, state.specs || [], state.tasks || [], state.localTasks || []),
            [cache, state.specs, state.tasks, state.localTasks],
          )

          const body = []
          if (state.status === 'loading') {
            // Reserve the real row geometry so nothing shifts when data lands.
            body.push(
              h(
                'ul',
                { key: 'load', className: 'nda-harness-cards', 'aria-busy': 'true' },
                ...[0, 1, 2].map(index =>
                  h(
                    'li',
                    { key: 'sk-' + index, className: 'nda-harness-skeleton' },
                    h('span', {
                      className: 'nda-harness-shimmer',
                      style: { width: '14px', height: '14px', borderRadius: '50%' },
                    }),
                    h('span', {
                      className: 'nda-harness-shimmer',
                      style: { width: '34px', height: '12px' },
                    }),
                    h('span', {
                      className: 'nda-harness-shimmer',
                      style: { flex: '1 1 auto', height: '12px', maxWidth: (58 - index * 12) + '%' },
                    }),
                  ),
                ),
              ),
            )
            body.push(
              h('div', { key: 'load-note', className: 'nda-harness-note', role: 'status' }, t('note.loading')),
            )
          } else if (state.status === 'failed') {
            body.push(
              h(
                'div',
                { key: 'failed', className: 'nda-harness-note nda-harness-error', role: 'alert' },
                t('error.read'),
              ),
            )
          } else {
            const open = rows.filter(row => row.state !== 'CLOSED')
            const done = rows.filter(row => row.state === 'CLOSED')

            const card = row => {
              const status = statusOf(row, t)
              // One horizontal line per issue: glyph, number, title, then the
              // secondary facts as separate columns. The title is the only
              // flexible cell, so the metadata keeps a stable position down the
              // list and the eye scans columns instead of reading paragraphs.
              const meta = []
              if (row.spec) {
                meta.push(
                  h(
                    'span',
                    { key: 'spec', className: 'nda-harness-cell nda-harness-cell-spec', title: row.spec.path },
                    row.spec.file.replace(/\.md$/i, ''),
                  ),
                )
              }
              if (row.task && row.task.stage && !row.local) {
                meta.push(
                  h(
                    'span',
                    { key: 'stage', className: 'nda-harness-cell nda-harness-cell-stage' },
                    stageLabel(row.task.stage, t),
                  ),
                )
              }
              const labels = (row.labels || []).slice(0, 2)
              if (labels.length) {
                meta.push(
                  h(
                    'span',
                    { key: 'labels', className: 'nda-harness-cell nda-harness-cell-labels' },
                    ...labels.map(label =>
                      h('span', { key: label, className: 'nda-harness-chip' }, label),
                    ),
                  ),
                )
              }
              return h(
                'button',
                {
                  key: row.key,
                  type: 'button',
                  className: 'nda-harness-card',
                  // The full title is never withheld: the row's accessible name
                  // and its tooltip both carry it, even when the cell clips.
                  title: badgeOf(row) + '  ' + (row.title || '') + '\n' + (row.repo || t('note.localRepo')),
                  'aria-label': rowAria(row, t, status),
                  onClick: () => openIssue(sessionId, row, setFailure),
                },
                h(StatusGlyph, { shape: status.shape, tone: status.tone }),
                h('span', { className: 'nda-harness-num' }, badgeOf(row)),
                h('span', { className: 'nda-harness-card-title' }, row.title || row.key),
                ...meta,
                h(
                  'span',
                  {
                    className:
                      'nda-harness-status' +
                      (status.tone === 'attention' || status.tone === 'failed'
                        ? ' nda-harness-status-' + status.tone
                        : ''),
                  },
                  status.text,
                ),
              )
            }

            if (open.length) {
              body.push(
                h(
                  'div',
                  {
                    key: 'live',
                    className: 'nda-harness-sr',
                    role: 'status',
                    'aria-atomic': 'true',
                  },
                  open.length === 1 ? t('live.countOne') : t('live.count', { count: open.length }),
                ),
              )
              body.push(
                h(
                  'ul',
                  { key: 'open-cards', className: 'nda-harness-cards' },
                  ...open.map(row => h('li', { key: row.key }, card(row))),
                ),
              )
            }
            if (done.length) {
              body.push(
                h(
                  'div',
                  { key: 'done-head', className: 'nda-harness-group-head' },
                  t('note.recentlyDone'),
                  h('span', { className: 'nda-harness-count' }, String(done.length)),
                ),
              )
              body.push(
                h(
                  'ul',
                  { key: 'done-cards', className: 'nda-harness-cards' },
                  ...done.map(row => h('li', { key: row.key }, card(row))),
                ),
              )
            }
            if (!open.length && !done.length) {
              body.push(
                h(
                  'div',
                  { key: 'empty', className: 'nda-harness-empty' },
                  h('div', { className: 'nda-harness-empty-title' }, t('note.noIssues')),
                  h('div', { className: 'nda-harness-note' }, t('note.noIssuesHint')),
                ),
              )
            }

            const cacheState = state.cache ? state.cache.status : 'none'
            const localOnlyCache = !!cache && Array.isArray(cache.repos) && cache.repos.length > 0
              && !cache.repos.some(repo => repo.workflowMode !== 'autonomous')
            if (cacheState !== 'ready' || localOnlyCache) {
              if (!rows.some(row => row.local)) {
                body.push(
                  h(
                    'div',
                    { key: 'cache', className: 'nda-harness-note' },
                    cacheState === 'none'
                      ? t('note.noCache')
                      : t('note.localOnly', { command: 'gh auth login' }),
                  ),
                )
              } else {
                body.push(h('div', { key: 'cache', className: 'nda-harness-note' }, t('note.localTasks')))
              }
              if (cache && cache.failures && cache.failures.length) {
                body.push(
                  h(
                    'div',
                    { key: 'fail', className: 'nda-harness-note nda-harness-warn' },
                    t('note.failures', { repos: cache.failures.map(item => item.repo).join(', ') }),
                  ),
                )
              }
            } else {
              if (rows.some(row => row.local)) {
                body.push(h('div', { key: 'local-note', className: 'nda-harness-note' }, t('note.localTasks')))
              }
              const freshness = freshnessOf(cache.fetchedAt, t)
              if (freshness) body.push(h('div', { key: 'age', className: 'nda-harness-note' }, freshness))
              if (cache.failures && cache.failures.length) {
                body.push(
                  h(
                    'div',
                    { key: 'fail', className: 'nda-harness-note nda-harness-warn' },
                    t('note.failures', { repos: cache.failures.map(item => item.repo).join(', ') }),
                  ),
                )
              }
            }
          }

          if (failure) {
            body.push(h('div', { key: 'failure', className: 'nda-harness-note nda-harness-error' }, failure))
          }

          const ov = cache && cache.openviking ? cache.openviking : { connection: 'missing_key', sourceCount: 0, sources: [] }
          body.push(h('div', { key: 'openviking', className: 'nda-harness-note' },
            t('panel.openviking') + ': ' + String(ov.connection || 'off') +
            (ov.reason ? ' (' + ov.reason + ')' : '')))
          body.push(h('div', { key: 'openviking-sources', className: 'nda-harness-note' },
            t('panel.sources') + ': ' + String(ov.sourceCount || 0) +
            (Array.isArray(ov.sources) && ov.sources.length ? ' ' + ov.sources.join(', ') : '')))
          body.push(h('div', { key: 'openviking-preview', className: 'nda-harness-note' },
            t('panel.capturePreview') + ': ' + String(ov.preview || '')))
          body.push(h('button', {
            key: 'openviking-reject',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_REJECT_COMMAND, [
                String((ov.candidate && ov.candidate.summary) || ov.preview || ''),
                String((ov.candidate && ov.candidate.user) || ov.captureUser || ''),
                String((ov.candidate && ov.candidate.project) || ov.captureProject || ''),
                String((ov.candidate && ov.candidate.peer) || ov.captureProject || ''),
                String((ov.candidate && ov.candidate.task) || ''),
                String((ov.candidate && ov.candidate.revision) || ''),
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureReject')))
          body.push(h('div', { key: 'openviking-capture-mode', className: 'nda-harness-note' },
            t('panel.captureMode') + ': ' + String(ov.captureMode || ov.capture || 'off')))
          body.push(h('button', {
            key: 'openviking-capture-mode-off',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_MODE_COMMAND, [
                String(ov.captureUser || ''),
                String(ov.captureProject || ''),
                'off',
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureMode') + ': off'))
          body.push(h('button', {
            key: 'openviking-capture-mode-explicit',
            type: 'button',
            className: 'nda-harness-action',
            onClick: async () => {
              const bus = commandBus()
              if (!bus) return
              await bus.execute(sessionId, '/' + CAPTURE_MODE_COMMAND, [
                String(ov.captureUser || ''),
                String(ov.captureProject || ''),
                'explicit',
              ])
              setTick(value => value + 1)
            },
          }, t('panel.captureMode') + ': explicit'))
          body.push(h('div', { key: 'openviking-receipt', className: 'nda-harness-note' },
            t('panel.captureReceipt') + ': ' + String(ov.receipt || '')))
          body.push(h('div', { key: 'openviking-skill-hub', className: 'nda-harness-note' },
            t('panel.skillHub') + ': ' + String(ov.skillHub || 'off')))

          return h(
            'div',
            { className: 'nda-harness-view' },
            style,
            h(
              'div',
              { className: 'nda-harness-view-inner' },
              h(
                'div',
                { className: 'nda-harness-view-head' },
                h(
                  'div',
                  { className: 'nda-harness-view-headtext' },
                  h('div', { className: 'nda-harness-view-title' }, t('view.title')),
                  h('div', { className: 'nda-harness-note' }, t('view.subtitle')),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'nda-harness-refresh',
                    disabled: busy,
                    'aria-busy': busy ? 'true' : undefined,
                    onClick: refresh,
                  },
                  h(RefreshGlyph, { busy }),
                  busy ? t('refresh.busy') : t('refresh.action'),
                ),
              ),
              ...body,
            ),
          )
        }

        /* ------------------------------------------------------ registration */

        ctx.slots.inject('conversation.session.panel.section', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.panel.section',
              id: SECTION_ID,
              order: 120,
              label: () => t('section.title'),
              locale: NS,
            },
            SddSection,
          ),
        )

        ctx.slots.inject('conversation.view', () =>
          ctx.slots.register(
            {
              name: 'conversation.view',
              id: 'nda-harness-issues',
              order: 20,
              locale: NS,
              label: () => t('view.title'),
            },
            IssuesView,
          ),
        )

        /**
         * The detail tab type, and the body that renders under it.
         *
         * `sidebarRightTabs` belongs to a plugin that activates on its own
         * schedule, so reading it once with `ctx.get` during `apply` saw
         * nothing whenever this half loaded first: the type was never
         * registered, and the Issues row then failed with
         * `no tab type is registered as "nda-harness-issue"`. `ctx.inject`
         * waits for the service instead, and the body registers inside the
         * same scope so the pair lives and dies together — the two stages the
         * sidebar's own contract requires.
         */
        ctx.inject(['sidebarRightTabs'], scope => {
          scope.effect(
            () =>
              scope.sidebarRightTabs.register({
                id: TAB_ID,
                kind: TAB_KIND,
                multiple: true,
                keepMounted: true,
                title: () => t('section.title'),
                // Deliberately no `guide` entry: the issue list lives in the
                // header View beside Chat and Trajectory, and this tab is the
                // detail of one issue, opened from there or from the panel.
              }),
            'nda-harness: issue tab type',
          )
          // The body registers under the type's own `id`, which is the key the
          // seat dispatches, and only while that type is registered.
          scope.slots.inject('sidebar.right.pane.tab', () =>
            scope.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS }, IssueTab),
          )
        })
      },
    }
  },
})
