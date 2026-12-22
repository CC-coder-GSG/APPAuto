import { api } from '../api.js';
import { state } from '../state.js';
import { confirmDialog, promptDialog, formDialog } from '../components/dialog.js?v=20261130-bv-1';
import { withPrefix, renderBugLink, renderCaseLink } from '../utils.js';
const TAB_PERMISSION_OPTIONS = [
  { key: 'bugly', label: 'Bugly 问题中心' },
  { key: 'competitor-analysis', label: '竞品分析工作台' },
  { key: 'database-compare', label: '实用工具（数据库对比）' },
  { key: 'assign', label: '任务分配台' },
  { key: 'mine', label: '我的工作台' },
  { key: 'task-board', label: '任务看板' },
  { key: 'feedback', label: '反馈记录与处理' },
  { key: 'retest', label: '复测工作台' },
  { key: 'overall-test', label: '整体测试' },
  { key: 'field-test', label: '外业测试' },
  { key: 'build-records', label: '构建记录' },
  { key: 'testcase-center', label: '用例中心' },
  { key: 'report', label: '报表中心' },
  { key: 'activity', label: '活动中心' },
  { key: 'data', label: '数据管理台' },
  { key: 'zentao-ai', label: '禅道AI用例生成' },
  { key: 'cad-test', label: 'CAD测试统计' },
  { key: 'terminal', label: '终端控制台' },
  { key: 'learning', label: '学习中心' },
];

// ── 分区切换（2026-11-24 排版 v2）：录入与创建 / 禅道同步 / 用户与权限 / 质量资产大盘 ──
const DM_PANEL_KEY = 'omniqa.dataPanel';
let dmIsAdmin = true;

function dmStoredPanel() {
  try { return localStorage.getItem(DM_PANEL_KEY) || ''; } catch { return ''; }
}

export function showDataPanel(key, { remember = true } = {}) {
  const root = document.getElementById('tab-data');
  if (!root) return;
  const tabs = [...root.querySelectorAll('[data-dm-tab]')].filter((b) => !b.hidden);
  if (!tabs.some((b) => b.dataset.dmTab === key)) key = tabs[0]?.dataset.dmTab || 'assets';
  root.querySelectorAll('[data-dm-tab]').forEach((b) => {
    const on = b.dataset.dmTab === key;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  root.querySelectorAll('[data-dm-panel]').forEach((panel) => { panel.hidden = panel.dataset.dmPanel !== key; });
  if (remember) { try { localStorage.setItem(DM_PANEL_KEY, key); } catch { /* 隐私模式 */ } }
}

// 只读账号看不到录入/同步两个分区
function syncDataSubnav(isAdmin) {
  dmIsAdmin = isAdmin;
  const root = document.getElementById('tab-data');
  if (!root) return;
  root.querySelectorAll('[data-dm-tab][data-admin-only]').forEach((b) => { b.hidden = !isAdmin; });
  const current = root.querySelector('[data-dm-tab].is-on')?.dataset.dmTab;
  showDataPanel(current || dmStoredPanel() || (isAdmin ? 'create' : 'assets'), { remember: false });
}

document.addEventListener('click', (e) => {
  const tab = e.target.closest?.('#tab-data [data-dm-tab]');
  if (tab) showDataPanel(tab.dataset.dmTab);
});
syncDataSubnav(String(window.currentUser?.role || 'admin') === 'admin');

const DM_STATUS_TONE = { active: 'bad', resolved: 'warn', closed: 'ok', rejected: 'muted' };
const dmChip = (text, tone = '', title = '') =>
  `<span class="mrc-chip${tone ? ` mrc-chip--${tone}` : ''}"${title ? ` title="${title}"` : ''}>${text}</span>`;
const dmIcon = (id) => `<svg class="ui-ic tw-ic" aria-hidden="true"><use href="#i-${id}"/></svg>`;
const dmBtn = (label, onclick, { kind = 'ghost', icon = '', title = '' } = {}) =>
  `<button type="button" class="mrc-btn tw-btn tw-btn--${kind}${kind === 'ghost' || kind === 'danger' ? ' secondary' : ''}"${title ? ` title="${title}"` : ''} onclick="${onclick}">${icon ? dmIcon(icon) : ''}<span>${label}</span></button>`;

function bugZentaoMeta(b) {
  const parts = [];
  if (b.zentao_live_status) {
    parts.push(dmChip(escapeHtmlData(b.zentao_live_status), DM_STATUS_TONE[String(b.zentao_live_status).toLowerCase()] || ''));
  }
  if (b.zentao_deleted) parts.push(dmChip('禅道已删除', 'bad'));
  if (b.zentao_closed_by_name) parts.push(dmChip(`关闭：${escapeHtmlData(b.zentao_closed_by_name)}`, 'ok'));
  if (b.last_zentao_synced_at) parts.push(dmChip(`同步 ${escapeHtmlData(b.last_zentao_synced_at)}`, 'muted'));
  return parts.join('');
}

function isMajorExpanded(majorId) {
  return state.dataTreeExpandedMajors[String(majorId)] === true;
}

function setMajorExpanded(majorId, expanded) {
  state.dataTreeExpandedMajors[String(majorId)] = !!expanded;
}

export function toggleMajorBody(majorId) {
  const body = document.getElementById('major_body_' + majorId);
  if (!body) return;
  const willExpand = body.classList.contains('hidden');
  body.classList.toggle('hidden');
  setMajorExpanded(majorId, willExpand);
}

export async function createVersion() {
  try {
    const version_no = (window.createVersionNo?.value || '').trim();
    const version_type = window.createVersionType?.value;
    const parentRaw = window.createVersionParent?.value;
    const parent_id = version_type === 'minor' ? Number(parentRaw) : null;
    const software_id = Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);
    if (!version_no) {
      window.showMessage && window.showMessage('请填写版本号', 'error');
      return;
    }
    if (version_type === 'minor' && !parentRaw) {
      window.showMessage && window.showMessage('minor 版本必须选择父大版本', 'error');
      return;
    }
    if (version_type === 'major' && !software_id) {
      window.showMessage && window.showMessage('请先在顶部切换或创建软件', 'error');
      return;
    }
    await api('/versions', { method: 'POST', headers: window.H, body: { version_no, version_type, parent_id, software_id: version_type === 'major' ? software_id : null } });
    window.createVersionNo.value = '';
    window.createVersionType.value = 'major';
    window.toggleCreateVersionParent && window.toggleCreateVersionParent();
    await window.loadVersions();
    await loadDataOverview();
    window.showMessage && window.showMessage('创建版本成功', 'success');
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '创建版本失败', 'error');
  }
}

export async function createUser() {
  try {
    const username = (window.createUsername?.value || '').trim();
    const password = (window.createPassword?.value || '').trim();
    const role = window.createUserRole?.value;
    if (!username || !password) {
      window.showMessage && window.showMessage('请填写用户名和密码', 'error');
      return;
    }
    await api('/users', { method: 'POST', headers: window.H, body: { username, password, role } });
    window.createUsername.value = '';
    window.createPassword.value = '';
    window.createUserRole.value = 'user';
    await window.loadUsers();
    await loadDataOverview();
    window.showMessage && window.showMessage('创建用户成功', 'success');
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '创建用户失败', 'error');
  }
}

export async function createReq() {
  try {
    const title = (window.createReqTitle?.value || '').trim();
    const reqNo = withPrefix('r#', window.createReqNo?.value || '');
    const major_version_id = Number(window.createReqMajorSelect?.value || 0);
    if (!major_version_id) {
      window.showMessage && window.showMessage('请先去【数据管理台】创建一个大版本！', 'error');
      return;
    }
    if (!title) {
      window.showMessage && window.showMessage('请填写需求标题', 'error');
      return;
    }
    if (!reqNo) {
      window.showMessage && window.showMessage('请填写需求编号数字部分', 'error');
      return;
    }
    await api('/requirements', { method: 'POST', headers: window.H, body: { zentao_req_id: reqNo, title, major_version_id } });
    window.createReqTitle.value = '';
    window.createReqNo.value = '';
    window.showMessage && window.showMessage('需求已创建成功，请联系管理员分配人员或刷新列表', 'success');
    await loadDataOverview();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '创建需求失败', 'error');
  }
}

export function handleReqFileSelect(e) {
  const file = e.target.files[0];
  if (!file) return;
  if (typeof XLSX === 'undefined') {
    window.showMessage && window.showMessage('Excel 解析组件未加载，请检查 /static/vendor/xlsx.full.min.js', 'error');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = function(evt) {
    try {
      const data = new Uint8Array(evt.target.result);
      const workbook = XLSX.read(data, { type: 'array' });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const jsonArr = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
      parseExcelArray(jsonArr);
    } catch (err) {
      window.showMessage && window.showMessage('Excel 解析失败，请检查文件格式是否正确', 'error');
    }
    e.target.value = '';
  };
  reader.readAsArrayBuffer(file);
}

export function parseExcelArray(rows) {
  state.pendingImportReqs = [];
  let isDataStarted = false;
  let idIndex = -1;
  let titleIndex = -1;
  for (const row of rows) {
    if (!row || row.length === 0) continue;
    if (!isDataStarted) {
      idIndex = row.indexOf('编号');
      titleIndex = row.indexOf('需求名称');
      if (idIndex !== -1 && titleIndex !== -1) isDataStarted = true;
      continue;
    }
    if (idIndex !== -1 && titleIndex !== -1) {
      const rawId = String(row[idIndex] || '').trim();
      const rawTitle = String(row[titleIndex] || '').trim();
      const reqNo = rawId.replace(/\D/g, '');
      if (reqNo && rawTitle) {
        state.pendingImportReqs.push({ zentao_req_id: 'r#' + reqNo, title: rawTitle });
      }
    }
  }
  if (state.pendingImportReqs.length === 0) {
    window.showMessage && window.showMessage('未解析到数据，请确保表格中包含“编号”和“需求名称”列头！', 'error');
    return;
  }
  document.getElementById('importPreviewArea').classList.remove('hidden');
  document.getElementById('previewCount').innerText = state.pendingImportReqs.length;
  document.getElementById('previewList').innerHTML = state.pendingImportReqs.map((r) => `<div style="padding: 4px 0; border-bottom: 1px solid #f1f5f9;"><span class="badge" style="margin-right:8px">${r.zentao_req_id}</span> ${r.title}</div>`).join('');
  document.getElementById('importMajorSelect').innerHTML = document.getElementById('createReqMajorSelect').innerHTML;
}

export function cancelImport() {
  state.pendingImportReqs = [];
  document.getElementById('importPreviewArea').classList.add('hidden');
}

export async function confirmImport() {
  const majorId = Number(document.getElementById('importMajorSelect')?.value || 0);
  if (!majorId) {
    window.showMessage && window.showMessage('请选择要导入的大版本！', 'error');
    return;
  }
  try {
    const res = await api('/requirements/batch', {
      method: 'POST',
      headers: window.H,
      body: { major_version_id: majorId, items: state.pendingImportReqs },
    });
    const data = await res.json();
    window.showMessage && window.showMessage(`成功导入 ${data.count} 条新需求（已自动忽略系统中存在的重复项）！`, 'success');
    cancelImport();
    await loadDataOverview();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '导入失败', 'error');
  }
}

export async function loadDataOverview() {
  state.dataOverviewCache = await (await api('/admin/data-overview')).json();
  window.dataOverviewCache = state.dataOverviewCache;
  if (String(window.currentUser?.role || '') === 'admin') loadSoftwareList();
  if (!state.requirementLinkLogsLoaded) {
    state.requirementLinkLogsCache = [];
  }
  renderDataOverview();
}

export async function loadRequirementLinkLogs() {
  const block = document.getElementById('dataLinkLogsBlock');
  const logsBody = document.getElementById('dataLinkLogs');
  if (logsBody) {
    logsBody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;">正在加载日志...</td></tr>';
  }
  try {
    const res = await api('/admin/requirement-link-logs');
    const rows = await res.json();
    state.requirementLinkLogsCache = Array.isArray(rows) ? rows : [];
    state.requirementLinkLogsLoaded = true;
    if (block) block.open = true;
    renderDataOverview();
    window.showMessage && window.showMessage('关联日志加载完成', 'success');
  } catch (err) {
    if (logsBody) logsBody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;color:#dc2626;">日志加载失败</td></tr>';
    window.showMessage && window.showMessage(err.message || '加载日志失败', 'error');
  }
}

export async function setDataView(key, checked) {
  if (key === 'users') state.dataViewState.showUsers = checked;
  if (key === 'versions') state.dataViewState.showVersions = checked;
  window.dataViewState = state.dataViewState;
  if (!state.dataOverviewCache) {
    await loadDataOverview();
    return;
  }
  renderDataOverview();
  if (key === 'versions' && checked) expandAllMajorBodies();
}

export async function setDataViewBatch(showAll) {
  state.dataViewState.showUsers = showAll;
  state.dataViewState.showVersions = showAll;
  window.dataViewState = state.dataViewState;
  const usersToggle = document.getElementById('toggleDataUsers');
  const versionsToggle = document.getElementById('toggleDataVersions');
  if (usersToggle) usersToggle.checked = showAll;
  if (versionsToggle) versionsToggle.checked = showAll;
  if (!state.dataOverviewCache) {
    await loadDataOverview();
    if (showAll) expandAllMajorBodies();
    return;
  }
  renderDataOverview();
  if (showAll) expandAllMajorBodies();
}

export function expandAllMajorBodies() {
  document.querySelectorAll('[id^="major_body_"]').forEach((el) => {
    el.classList.remove('hidden');
    const idText = String(el.id || '').replace('major_body_', '');
    if (idText) setMajorExpanded(idText, true);
  });
}

export function renderDataOverview() {
  const data = state.dataOverviewCache || { users: [], versions: [], requirements: [], bugs: [] };
  const activeMajorIds = new Set((window.versions || []).filter((v) => v.version_type === 'major').map((v) => Number(v.id)));
  const isAdmin = String(window.currentUser?.role || '') === 'admin';
  const adminControls = document.getElementById('dataAdminControls');
  const readOnlyHint = document.getElementById('dataReadonlyHint');
  const dangerHint = document.getElementById('dataDangerHint');
  if (adminControls) adminControls.classList.toggle('hidden', !isAdmin);
  if (readOnlyHint) readOnlyHint.classList.toggle('hidden', isAdmin);
  if (dangerHint) dangerHint.classList.toggle('hidden', !isAdmin);
  if (isAdmin !== dmIsAdmin || !document.querySelector('#tab-data [data-dm-tab].is-on')) syncDataSubnav(isAdmin);
  const usersCount = document.getElementById('dataUsersCount');
  if (usersCount) usersCount.textContent = (data.users || []).length ? `${(data.users || []).length} 人` : '';
  const usersCard = document.getElementById('dataUsersCard');
  if (usersCard) usersCard.classList.toggle('hidden', !state.dataViewState.showUsers);
  const dataUsers = document.getElementById('dataUsers');
  if (state.dataViewState.showUsers && dataUsers) {
    dataUsers.innerHTML = (data.users || []).length === 0
      ? '<div class="dm-empty">暂无用户数据</div>'
      : (data.users || []).map((u) => {
        const safeUsername = String(u.username || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safeDisplayName = String(u.display_name || u.username || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safeZentaoAcc = String(u.zentao_account || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safeAllowedTabs = encodeURIComponent(JSON.stringify(u.allowed_tabs || []));
        const shown = escapeHtmlData(u.display_name || u.username || '');
        const initial = escapeHtmlData(Array.from(String(u.display_name || u.username || '?'))[0].toUpperCase());
        const perms = Array.isArray(u.allowed_tabs) && u.allowed_tabs.length
          ? dmChip(`页面权限 ${u.allowed_tabs.length} 项`, 'purple') : '';
        const actions = isAdmin ? `<div class="dm-user-actions">
            ${dmBtn('页面权限', `openUserTabPermissionModal(${u.id}, '${safeUsername}', decodeURIComponent('${safeAllowedTabs}'))`, { icon: 'lock' })}
            ${dmBtn('重命名', `renameUserDisplayName(${u.id}, '${safeDisplayName}', '${safeUsername}')`)}
            ${dmBtn('禅道账号', `editUserZentaoAccount(${u.id}, '${safeZentaoAcc}', '${safeUsername}')`, { icon: 'plug' })}
            ${dmBtn(`设为${u.role === 'admin' ? '普通用户' : '管理员'}`, `toggleRole(${u.id},'${u.role}')`)}
            ${dmBtn(u.is_team_member ? '设为编外' : '设为组员', `toggleTeamMember(${u.id}, ${u.is_team_member ? false : true})`, { title: '编外：从不计入团队统计（如同步机器人、外部协作）。员工离职请用「办理离职」' })}
            ${u.left_at
              ? dmBtn('撤销离职', `undoDepartUser(${u.id}, '${safeDisplayName}')`)
              : dmBtn('办理离职', `departUser(${u.id}, '${safeDisplayName}')`, { title: '保留历史统计，不再出现在指派下拉，报表对比栏按在职期显示，并禁止登录' })}
            ${dmBtn('重置密码', `resetUserPassword(${u.id}, '${safeUsername}')`)}
            ${dmBtn('删除', `removeUser(${u.id}, '${safeUsername}')`, { kind: 'danger' })}
          </div>` : '';
        return `<div class="dm-user">
          <span class="dm-avatar${u.role === 'admin' ? ' is-admin' : ''}" aria-hidden="true">${initial}</span>
          <div class="dm-user-main">
            <div class="dm-user-name"><b title="${shown}">${shown}</b><span>@${escapeHtmlData(u.username || '')}</span></div>
            <div class="dm-user-tags">
              ${u.role === 'admin' ? dmChip('管理员', 'warn') : dmChip('普通用户', 'outline')}
              ${u.is_team_member ? dmChip('组员', 'ok') : dmChip('编外', 'muted')}
              ${u.left_at ? dmChip(`已离职 ${escapeHtmlData(u.left_at)}`, 'warn', '最后在职日；历史数据仍计入团队统计') : ''}
              ${perms}
              ${u.zentao_account ? dmChip(`禅道 ${escapeHtmlData(u.zentao_account)}`, 'info') : dmChip('未绑定禅道', 'muted')}
            </div>
          </div>
          ${actions}
        </div>`;
      }).join('');
  } else if (dataUsers) {
    dataUsers.innerHTML = '';
  }

  const logsBody = document.getElementById('dataLinkLogs');
  if (logsBody) {
    if (!state.requirementLinkLogsLoaded) {
      logsBody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center;">点击“加载日志”后显示内容</td></tr>';
    } else {
      const logs = (state.requirementLinkLogsCache || [])
      .filter((x) => activeMajorIds.size === 0 || activeMajorIds.has(Number(x.target_major_id || 0)) || activeMajorIds.has(Number(x.source_major_id || 0)));
      logsBody.innerHTML = logs.length === 0
        ? '<tr><td colspan="6" class="muted" style="text-align:center;">暂无关联记录</td></tr>'
        : logs.map((l) => {
          const timeText = l.created_at ? new Date(l.created_at).toLocaleString() : '-';
          const srcReq = l.source_zentao_req_id ? `${l.source_zentao_req_id} ${l.source_title || ''}` : '-';
          const dstReq = l.target_zentao_req_id ? `${l.target_zentao_req_id} ${l.target_title || ''}` : '-';
          return `<tr>
            <td>${timeText}</td>
            <td>${l.actor_name || '未知'}</td>
            <td>${l.source_major_name || '未知'}</td>
            <td>${l.target_major_name || '未知'}</td>
            <td>${srcReq}</td>
            <td>${dstReq}</td>
          </tr>`;
        }).join('');
    }
  }

  const majors = (data.versions || []).filter((v) => v.version_type === 'major' && activeMajorIds.has(Number(v.id)));
  const minors = (data.versions || []).filter((v) => v.version_type === 'minor' && activeMajorIds.has(Number(v.parent_id)));
  const minorMap = {};
  minors.forEach((m) => { minorMap[m.id] = m.version_no; });
  let treeHtml = '';
  majors.forEach((major) => {
    const majorMinors = minors.filter((m) => m.parent_id === major.id);
    const reqs = (data.requirements || []).filter((r) => r.major_version_id === major.id && activeMajorIds.has(Number(r.major_version_id)));
    const majorOpen = isMajorExpanded(major.id);
    let minorHtml = majorMinors.map((m) => {
      const actionHtml = isAdmin
        ? `<button type="button" class="dm-mini" title="编辑子版本" onclick="editVersion(${m.id},'${m.version_no}','minor',${major.id})">✎</button><button type="button" class="dm-mini is-danger" title="删除子版本" onclick="removeVersion(${m.id})">×</button>`
        : '';
      return `<span class="dm-minor">${escapeHtmlData(m.version_no)}${actionHtml}</span>`;
    }).join('');
    if (!minorHtml) minorHtml = '<span class="dm-empty-inline">暂无发包记录</span>';
    let reqHtml = reqs.map((req) => {
      const safeReqNo = String(req.zentao_req_id || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const safeReqTitle = String(req.title || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const reqBugs = (data.bugs || []).filter((b) => b.requirement_id === req.id);
      const freeBugs = reqBugs.filter((b) => b.source_type === 'manual');
      const caseBugs = reqBugs.filter((b) => b.source_type === 'case');
      const notesSummary = (req.test_notes || '').trim();
      const notesMeta = req.test_notes_updated_at
        ? `最后更新：${req.test_notes_updated_by_name || '未知'} ${new Date(req.test_notes_updated_at).toLocaleString()}`
        : '';
      const storyBadge = req.zentao_story_id
        ? dmChip(`Story ${req.zentao_story_id}`, 'info')
        : dmChip('未绑定 Story', 'muted');
      const bugLine = (b, label) => {
        const actions = isAdmin
          ? `<button type="button" class="dm-mini" title="编辑 Bug" onclick="editBug(${b.id},'${b.bug_id}')">✎</button><button type="button" class="dm-mini is-danger" title="删除 Bug" onclick="removeBug(${b.id})">×</button>`
          : '';
        return `<div class="dm-bug">
          <span class="dm-bug-main"><em>${label}</em>${renderBugLink(b)}<span class="dm-bug-build">发包 ${escapeHtmlData(minorMap[b.found_minor_version_id] || '未知')}</span></span>
          <span class="dm-bug-tags">${bugZentaoMeta(b)}<button type="button" class="dm-mini" title="Bug 时间线" onclick="openAuditTimelineModal('bug', ${b.id}, 'Bug 时间线')">${dmIcon('clock')}</button>${actions}</span>
        </div>`;
      };
      const casesListHtml = (req.case_ids || []).map((cId) => {
        const relatedBugs = caseBugs.filter((b) => b.source_ref === cId);
        const bHtml = relatedBugs.length
          ? relatedBugs.map((b) => bugLine(b, '关联 Bug')).join('')
          : '<div class="dm-bug is-clean">完美通过，无关联 Bug</div>';
        const caseObj = (req.test_cases || []).find((x) => String(x.zentao_case_id) === String(cId));
        return `<div class="dm-case"><div class="dm-case-head">用例 ${caseObj ? renderCaseLink(caseObj) : escapeHtmlData(cId)}</div>${bHtml}</div>`;
      }).join('');
      const freeBugsHtml = freeBugs.map((b) => bugLine(b, '自由 Bug')).join('');
      const reqActionButtons = isAdmin
        ? dmBtn('修正自动归集', `event.stopPropagation(); openRequirementStoryBindingModal(${req.id}, '${safeReqNo}', '${safeReqTitle}', ${req.zentao_story_id || 'null'})`)
          + dmBtn('编辑', `event.stopPropagation(); editReq(${req.id},'${req.zentao_req_id}','${req.title}',${major.id})`)
          + dmBtn('删除', `event.stopPropagation(); removeReq(${req.id})`, { kind: 'danger' })
        : '';
      return `
      <div class="dm-req">
        <div class="dm-req-head" onclick="document.getElementById('req_body_${req.id}').classList.toggle('hidden')">
          <svg class="dm-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
          <span class="dm-req-title"><b>${escapeHtmlData(req.zentao_req_id)}</b><span>${escapeHtmlData(req.title)}</span>${storyBadge}</span>
          <span class="dm-req-meta">${dmChip(`用例 ${(req.case_ids || []).length}`, 'outline')}${reqBugs.length ? dmChip(`Bug ${reqBugs.length}`, 'bad') : ''}</span>
          <span class="dm-req-actions">${dmBtn('时间线', `event.stopPropagation(); openAuditTimelineModal('requirement', ${req.id}, '需求时间线')`, { icon: 'clock' })}${reqActionButtons}</span>
        </div>
        <div id="req_body_${req.id}" class="hidden dm-req-body">
          <div class="dm-notes${notesSummary ? '' : ' is-empty'}">
            <b>测试要点</b>
            <span>${notesSummary ? escapeHtmlData(notesSummary.length > 60 ? `${notesSummary.slice(0, 60)}...` : notesSummary) : '无'}</span>
            ${notesMeta ? `<em>${escapeHtmlData(notesMeta)}</em>` : ''}
          </div>
          <div class="dm-req-cols">
            <div class="dm-block"><div class="dm-block-head">测试用例与关联 Bug</div>${casesListHtml || '<div class="dm-empty-inline">暂无用例</div>'}</div>
            <div class="dm-block"><div class="dm-block-head">自由 Bug 池</div>${freeBugsHtml || '<div class="dm-empty-inline">暂无自由 Bug</div>'}</div>
          </div>
        </div>
      </div>`;
    }).join('');
    if (!reqHtml) reqHtml = '<div class="dm-empty-inline">暂无下辖需求</div>';
    const majorActionButtons = isAdmin
      ? dmBtn('编辑版本', `event.stopPropagation(); editVersion(${major.id},'${major.version_no}','major',null)`)
        + dmBtn('删除整体', `event.stopPropagation(); removeVersion(${major.id})`, { kind: 'danger', title: '会级联删除其下需求、用例和 Bug' })
      : '';
    const majorBugCount = (data.bugs || []).filter((b) => reqs.some((r) => r.id === b.requirement_id)).length;
    treeHtml += `
    <div class="dm-major">
      <div class="dm-major-head" onclick="toggleMajorBody(${major.id})">
        <svg class="dm-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
        <span class="dm-major-title"><em>大版本</em><b>${escapeHtmlData(major.version_no)}</b></span>
        <span class="dm-major-meta">${dmChip(`子版本 ${majorMinors.length}`, 'outline')}${dmChip(`需求 ${reqs.length}`, 'info')}${majorBugCount ? dmChip(`Bug ${majorBugCount}`, 'bad') : ''}</span>
        <span class="dm-major-actions">${majorActionButtons}</span>
      </div>
      <div id="major_body_${major.id}" class="dm-major-body ${majorOpen ? '' : 'hidden'}">
        ${state.dataViewState.showVersions ? `<div class="dm-block">
          <div class="dm-block-head">版本发包履历</div>
          <div class="dm-minors">${minorHtml}</div>
        </div>` : '<div class="dm-empty-inline">版本信息已隐藏</div>'}
        <div class="dm-block">
          <div class="dm-block-head">下辖需求清单 <span>${reqs.length}</span></div>
          ${reqHtml}
        </div>
      </div>
    </div>`;
  });
  document.getElementById('dataTreeArea').innerHTML = treeHtml || '<div class="dm-empty">系统中暂无数据，请先创建大版本</div>';
}


export async function toggleRole(userId, currentRole) {
  const nextRole = currentRole === 'admin' ? 'user' : 'admin';
  if (!(await confirmDialog({ icon: 'i-user', title: '修改用户角色', message: `将该用户设为${nextRole === 'admin' ? '管理员' : '普通用户'}。`, okText: `设为${nextRole === 'admin' ? '管理员' : '普通用户'}` }))) return;
  try {
    await api(`/users/${userId}/role`, { method: 'PUT', headers: window.H, body: { role: nextRole } });
    window.showMessage && window.showMessage('角色切换成功', 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '角色切换失败', 'error');
  }
}

export async function createSoftware() {
  try {
    const name = (window.createSoftwareName?.value || '').trim();
    if (!name) {
      window.showMessage && window.showMessage('请输入软件名称', 'error');
      return;
    }
    await api('/softwares', { method: 'POST', headers: window.H, body: { name } });
    window.createSoftwareName.value = '';
    if (typeof window.loadSoftwares === 'function') {
      await window.loadSoftwares();
      await window.onSoftwareChange();
    }
    window.showMessage && window.showMessage('软件创建成功', 'success');
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '创建软件失败', 'error');
  }
}

// ── 已有软件：列出版本数与占用情况，无业务数据的可删除 ──
let dmSoftwares = [];
let dmSoftwareSeq = 0;
let dmLastDeletedSoftware = 0;  // 实时事件可能比删除请求先回来，靠它区分是不是本页删的

export async function loadSoftwareList() {
  const box = document.getElementById('dataSoftwares');
  if (!box) return;
  const seq = ++dmSoftwareSeq;
  try {
    const rows = await (await api('/softwares/usage')).json();
    if (seq !== dmSoftwareSeq) return;  // 已有更新的一次请求
    dmSoftwares = rows;
    renderSoftwareList();
  } catch (err) {
    if (seq === dmSoftwareSeq) box.innerHTML = `<div class="dm-empty">软件列表加载失败：${escapeHtmlData(err.message || '未知错误')}</div>`;
  }
}

const softwareVersionText = (s) => (s.major_count || s.minor_count ? `大版本 ${s.major_count} · 子版本 ${s.minor_count}` : '无版本');

function renderSoftwareList() {
  const box = document.getElementById('dataSoftwares');
  if (!box) return;
  const currentId = Number(window.currentSoftwareId || 0);
  const last = dmSoftwares.length <= 1;
  box.innerHTML = dmSoftwares.map((s) => {
    const usage = s.blockers.map((b) => `${b.label} ${b.count}`);
    const created = String(s.created_at || '').slice(0, 16).replace('T', ' ');
    return `<div class="dm-software" data-software-id="${s.id}">
      <div class="dm-user-main">
        <div class="dm-user-name"><b title="${escapeHtmlData(s.name)}">${escapeHtmlData(s.name)}</b><span>创建于 ${escapeHtmlData(created)}</span></div>
        <div class="dm-user-tags">
          ${Number(s.id) === currentId ? dmChip('当前软件', 'ok') : ''}
          ${dmChip(softwareVersionText(s), 'muted')}
          ${usage.length
            ? dmChip(escapeHtmlData(usage.slice(0, 2).join(' · ') + (usage.length > 2 ? ` 等 ${usage.length} 类` : '')), 'muted', escapeHtmlData(usage.join('、')))
            : dmChip('无业务数据', 'warn')}
        </div>
      </div>
      <div class="dm-user-actions">${s.deletable && !last
        ? dmBtn('删除', `deleteSoftware(${s.id})`, { kind: 'danger', icon: 'trash', title: '删除该软件' })
        : `<span class="dm-software-lock">${s.deletable ? '至少保留一个' : '有数据，不可删除'}</span>`}</div>
    </div>`;
  }).join('') || '<div class="dm-empty">暂无软件</div>';
}

export async function deleteSoftware(id) {
  const target = dmSoftwares.find((s) => Number(s.id) === Number(id));
  if (!target) return;
  const ok = await confirmDialog({
    danger: true,
    title: '删除软件',
    sub: target.name,
    message: target.major_count + target.minor_count
      ? `将删除「${target.name}」及其名下的 ${target.major_count} 个大版本、${target.minor_count} 个子版本（均无业务数据），无法恢复。`
      : `将删除「${target.name}」。它没有版本和业务数据，删除后无法恢复。`,
    okText: '删除软件',
  });
  if (!ok) return;
  dmLastDeletedSoftware = Number(id);
  try {
    await api(`/softwares/${id}`, { method: 'DELETE' });
    window.showMessage && window.showMessage(`软件「${target.name}」已删除`, 'success');
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '删除软件失败', 'error');
  }
  // 失败也刷新：可能是别人刚往里加了数据，或已被别人删掉
  try {
    await window.refreshSoftwaresLive?.();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '刷新软件列表失败', 'error');
  }
  await loadSoftwareList();
}

export async function loadCreateSoftwareZtProjects() {
  const sel = document.getElementById('createSoftwareZtProject');
  if (!sel) return;
  sel.innerHTML = '<option value="">-- 加载中... --</option>';
  try {
    const res = await api('/zentao/projects');
    const projects = await res.json();
    if (!Array.isArray(projects) || projects.length === 0) {
      sel.innerHTML = '<option value="">-- 暂无可用项目（请先绑定禅道账号）--</option>';
      return;
    }
    sel.innerHTML = '<option value="">请选择禅道项目</option>' + projects.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  } catch (err) {
    sel.innerHTML = '<option value="">-- 加载失败 --</option>';
    window.showMessage && window.showMessage(err.message || '加载禅道项目失败', 'error');
  }
}

// 禅道项目的版本主要在别的软件名下时后端先不写入，确认后再带 move_from_other 重发。取消返回 null
async function postZtSync(url, body, targetName) {
  let data = await (await api(url, { method: 'POST', headers: window.H, body })).json();
  if (!data?.needs_confirm) return data;
  const { project_name: project, softwares } = data.needs_confirm;
  const from = softwares.map((s) => `「${s.name}」${s.versions.length} 个（${s.versions.slice(0, 4).join('、')}${s.versions.length > 4 ? ' 等' : ''}）`).join('；');
  const ok = await confirmDialog({
    icon: 'i-refresh', danger: true, title: '该禅道项目属于其他软件',
    message: `禅道项目「${project || body.zentao_project_id}」的大版本目前在：${from}。继续会把它们连同子版本、需求和 Bug 一起移到「${targetName}」。如果只是选错了软件，请取消。`,
    okText: '移过来并同步',
  });
  if (!ok) return null;
  data = await (await api(url, { method: 'POST', headers: window.H, body: { ...body, move_from_other: true } })).json();
  return data;
}

function ztSyncDetails(sync) {
  const rows = [
    ['软件改名', sync?.renamed_software ? [`${sync.renamed_software.old} → ${sync.renamed_software.name}`] : []],
    ['新增大版本', sync?.created_major], ['归位', sync?.moved_major], ['改名', sync?.renamed],
    ['跳过', sync?.skipped], ['拉取失败', sync?.failed],
  ].filter(([, list]) => list?.length);
  return rows.map(([label, list]) => `<div${label === '拉取失败' ? ' style="color:#dc2626;"' : ''}>${label}：${list.map((x) => escapeHtmlData(x)).join('；')}</div>`).join('');
}

export async function createSoftwareFromZentao() {
  const sel = document.getElementById('createSoftwareZtProject');
  const projectId = Number(sel?.value || 0);
  if (!projectId) {
    window.showMessage && window.showMessage('请选择禅道项目', 'error');
    return;
  }
  const projectName = (sel?.options[sel.selectedIndex]?.text || '').trim();
  const name = (window.createSoftwareName?.value || '').trim() || projectName;
  const syncMinor = document.getElementById('createSoftwareZtSyncMinor')?.value !== '0';
  const btn = document.getElementById('createSoftwareFromZtBtn');
  const resultEl = document.getElementById('createSoftwareFromZtResult');
  if (btn) { btn.disabled = true; btn.textContent = '处理中...'; }
  if (resultEl) { resultEl.style.display = 'none'; resultEl.textContent = ''; }
  try {
    const data = await postZtSync('/softwares/from-zentao',
      { name, zentao_project_id: projectId, zentao_project_name: projectName, sync_minor: syncMinor }, name);
    if (!data) return;
    if (window.createSoftwareName) window.createSoftwareName.value = '';
    if (typeof window.loadSoftwares === 'function') {
      await window.loadSoftwares();
      const select = document.getElementById('softwareSwitch');
      if (select && data?.software?.id) {
        select.value = String(data.software.id);
      }
      await window.onSoftwareChange();
    }
    await window.loadVersions();
    await loadDataOverview();
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:#16a34a; font-weight:bold;">✅ 已创建软件「${escapeHtmlData(data?.software?.name || name)}」并同步</span>　${escapeHtmlData(data?.sync?.summary || '')}${ztSyncDetails(data?.sync)}`;
    }
    window.showMessage && window.showMessage('软件已创建并同步版本：' + (data?.sync?.summary || ''), 'success');
  } catch (err) {
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:#dc2626;">❌ 失败：${err.message || '未知错误'}</span>`;
    }
    window.showMessage && window.showMessage(err.message || '建软件并拉取失败', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '建软件并拉取'; }
  }
}

export async function toggleTeamMember(userId, targetStatus) {
  const text = targetStatus ? '组员' : '编外人员';
  if (!(await confirmDialog({ icon: 'i-user', title: '修改组员状态', message: `将该用户设为${text}。`, okText: `设为${text}` }))) return;
  try {
    await api(`/users/${userId}/team-status`, { method: 'PUT', headers: window.H, body: { is_team_member: targetStatus } });
    window.showMessage && window.showMessage(`已更新为${text}`, 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '组员状态更新失败', 'error');
  }
}

function todayISODate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function departUser(userId, name) {
  let pending = null;
  try {
    pending = await (await api(`/users/${userId}/pending-work`)).json();
  } catch (_) { /* 统计失败不阻塞办理 */ }
  const left = [];
  if (pending?.requirements) left.push(`未测完的负责需求 ${pending.requirements} 条`);
  if (pending?.feedbacks) left.push(`待处理反馈 ${pending.feedbacks} 条`);
  if (pending?.tasks) left.push(`未完成看板任务 ${pending.tasks} 个`);
  const message = [
    '离职后：历史数据仍计入团队统计；不再出现在指派下拉和缺考名单；报表团队对比只在查询区间与在职期重叠时显示；账号禁止登录并立即下线。',
    left.length ? `
名下还有：${left.join('、')}，建议先转交给其他同事。` : '',
  ].join('');
  const pending$ = formDialog({
    icon: 'i-user',
    title: '办理离职',
    sub: name,
    message,
    okText: '确认离职',
    fields: [{
      name: 'left_at',
      label: '最后在职日',
      value: todayISODate(),
      validate: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? '' : '请选择有效日期'),
    }],
  });
  // 对话框字段是同步挂载的：换成日期框后 shell.js 会接管为自绘日历（点击弹出，仍可直接键入）
  const dateInput = document.querySelector('#taskOpDialog #taskOpField0');
  if (dateInput) dateInput.type = 'date';
  const values = await pending$;
  if (!values) return;
  try {
    await api(`/users/${userId}/departure`, { method: 'PUT', headers: window.H, body: { left_at: values.left_at } });
    window.showMessage && window.showMessage(`${name} 已办理离职`, 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '办理离职失败', 'error');
  }
}

export async function undoDepartUser(userId, name) {
  if (!(await confirmDialog({ icon: 'i-user', title: '撤销离职', sub: name, message: '清除离职日期并恢复登录，重新出现在指派下拉和报表中。', okText: '撤销离职' }))) return;
  try {
    await api(`/users/${userId}/departure`, { method: 'PUT', headers: window.H, body: { left_at: null } });
    window.showMessage && window.showMessage(`已撤销 ${name} 的离职`, 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '撤销离职失败', 'error');
  }
}

export async function removeUser(userId, username) {
  if (!(await confirmDialog({ danger: true, title: '删除用户', sub: username, message: '用户删除后无法恢复。', okText: '删除用户' }))) return;
  try {
    await api(`/users/${userId}`, { method: 'DELETE' });
    window.showMessage && window.showMessage('用户删除成功', 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '删除用户失败', 'error');
  }
}

function ensureUserTabPermissionModal() {
  let modal = document.getElementById('userTabPermissionModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'userTabPermissionModal';
  modal.className = 'hidden';
  modal.style.cssText = 'position:fixed; inset:0; background:rgba(15,23,42,.42); z-index:10000; display:none; align-items:center; justify-content:center;';
  modal.innerHTML = `
    <div style="width:min(640px, 94vw); max-height:90vh; overflow:auto; background:#fff; border-radius:14px; box-shadow:0 16px 40px rgba(0,0,0,.22); padding:22px;">
      <div class="row" style="justify-content:space-between; align-items:center; margin:0 0 14px;">
        <h3 id="userTabPermissionTitle" style="margin:0; color:#0f172a;">页面权限</h3>
        <button class="secondary" onclick="closeUserTabPermissionModal()">关闭</button>
      </div>
      <div id="userTabPermissionOptions" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:10px;"></div>
      <p class="muted" style="margin:14px 0 0; line-height:1.6;">勾选“Bugly 问题中心”即可查看并维护全部 Bugly 应用、问题与上报（含导入），取消勾选即关闭访问；Bugly 页面内不再单独授权。</p>
      <div class="row" style="justify-content:flex-end; margin:18px 0 0;">
        <button class="secondary" onclick="closeUserTabPermissionModal()">取消</button>
        <button onclick="saveUserTabPermissions()">保存权限</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  return modal;
}

export function openUserTabPermissionModal(userId, username, allowedTabs = []) {
  const modal = ensureUserTabPermissionModal();
  modal.dataset.userId = String(userId);
  const title = document.getElementById('userTabPermissionTitle');
  if (title) title.innerText = `页面权限：${username}`;
  const options = document.getElementById('userTabPermissionOptions');
  let normalizedTabs = allowedTabs;
  if (typeof normalizedTabs === 'string') {
    try {
      normalizedTabs = JSON.parse(normalizedTabs);
    } catch {
      normalizedTabs = [];
    }
  }
  const current = new Set(Array.isArray(normalizedTabs) ? normalizedTabs : []);
  if (options) {
    options.innerHTML = TAB_PERMISSION_OPTIONS.map((item) => `
      <label style="display:flex; align-items:center; gap:8px; padding:8px 10px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc;">
        <input type="checkbox" value="${item.key}" ${current.has(item.key) ? 'checked' : ''}>
        <span>${item.label}</span>
      </label>`).join('');
  }
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
}

export function closeUserTabPermissionModal() {
  const modal = document.getElementById('userTabPermissionModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
}

function ensureRequirementStoryBindingModal() {
  let modal = document.getElementById('requirementStoryBindingModal');
  if (modal) return modal;
  modal = document.createElement('div');
  modal.id = 'requirementStoryBindingModal';
  modal.className = 'hidden';
  modal.style.cssText = 'position:fixed; inset:0; background:rgba(15,23,42,.42); z-index:10000; display:none; align-items:center; justify-content:center;';
  modal.innerHTML = `
    <div style="width:min(720px, 94vw); max-height:90vh; overflow:auto; background:#fff; border-radius:14px; box-shadow:0 16px 40px rgba(0,0,0,.22); padding:22px;">
      <div class="row" style="justify-content:space-between; align-items:center; margin:0 0 12px;">
        <h3 id="requirementStoryBindingTitle" style="margin:0; color:#0f172a;">修正自动归集</h3>
        <button class="secondary" onclick="closeRequirementStoryBindingModal()">关闭</button>
      </div>
      <div class="muted" style="margin-bottom:12px;">修正的是需求的禅道 story 绑定。保存后，工作台中的自动归集用例和 story 级 Bug 都会随之变化。</div>
      <div class="row" style="align-items:flex-end; gap:10px; flex-wrap:wrap;">
        <div>
          <label style="font-size:12px; color:#64748b; display:block; margin-bottom:4px;">禅道 Story ID</label>
          <input id="requirementStoryBindingInput" inputmode="numeric" placeholder="留空表示清除绑定" oninput="digitsOnly(this)" style="min-width:220px;">
        </div>
        <button class="secondary" onclick="previewRequirementStoryBinding()">预览自动归集结果</button>
      </div>
      <div id="requirementStoryBindingPreview" style="margin-top:14px; padding:12px; border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc; min-height:120px;"></div>
      <div class="row" style="justify-content:flex-end; gap:8px; margin:18px 0 0;">
        <button class="secondary" onclick="clearRequirementStoryBinding()">清除绑定</button>
        <button class="secondary" onclick="closeRequirementStoryBindingModal()">取消</button>
        <button onclick="saveRequirementStoryBinding()">保存绑定</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  return modal;
}

export function openRequirementStoryBindingModal(requirementId, reqNo, title, currentStoryId) {
  const modal = ensureRequirementStoryBindingModal();
  modal.dataset.requirementId = String(requirementId);
  const titleEl = document.getElementById('requirementStoryBindingTitle');
  const input = document.getElementById('requirementStoryBindingInput');
  const preview = document.getElementById('requirementStoryBindingPreview');
  if (titleEl) titleEl.innerText = `修正自动归集：${reqNo} ${title}`;
  if (input) input.value = currentStoryId ? String(currentStoryId) : '';
  if (preview) {
    preview.innerHTML = currentStoryId
      ? `<div class="muted">当前已绑定 Story ${currentStoryId}。点击“预览自动归集结果”可查看会归集到多少用例和 Bug。</div>`
      : '<div class="muted">当前未绑定 Story。输入 Story ID 后可预览自动归集结果。</div>';
  }
  modal.classList.remove('hidden');
  modal.style.display = 'flex';
}

export function closeRequirementStoryBindingModal() {
  const modal = document.getElementById('requirementStoryBindingModal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.style.display = 'none';
}

function renderRequirementStoryBindingPreview(data) {
  const preview = document.getElementById('requirementStoryBindingPreview');
  if (!preview) return;
  const storyId = data?.preview_story_id;
  if (!storyId) {
    preview.innerHTML = '<div class="muted">当前预览为空绑定。保存后该需求将不再按禅道 story 自动归集用例和 story 级 Bug。</div>';
    return;
  }
  const testcaseLines = (data.sample_testcases || []).map((row) => `<div>• ${row.zentao_case_id || '-'} ${row.title || ''}</div>`).join('');
  const bugLines = (data.sample_bugs || []).map((row) => `<div>• ${row.bug_id || '-'} ${row.title || ''}</div>`).join('');
  const duplicateLines = (data.duplicate_requirements || []).map((row) => `<div>• ${row.zentao_req_id || '-'} ${row.title || ''} <span class="muted">(${row.major_version_name || '-'})</span></div>`).join('');
  preview.innerHTML = `
    <div class="row" style="gap:12px; flex-wrap:wrap; margin-bottom:10px;">
      <span class="badge" style="background:#eef6ff; color:#1d4ed8;">Story ${storyId}</span>
      <span class="badge" style="background:#ecfeff; color:#0f766e;">自动归集用例 ${Number(data?.testcase_total || 0)}</span>
      <span class="badge" style="background:#fff7ed; color:#c2410c;">自动归集Bug ${Number(data?.bug_total || 0)}</span>
    </div>
    <div style="margin-bottom:10px;">
      <div style="font-weight:600; color:#334155; margin-bottom:4px;">用例样本</div>
      ${testcaseLines || '<div class="muted">没有匹配到 testcase 镜像</div>'}
    </div>
    <div style="margin-bottom:10px;">
      <div style="font-weight:600; color:#334155; margin-bottom:4px;">Bug 样本</div>
      ${bugLines || '<div class="muted">当前大版本下没有匹配到 story 级 Bug</div>'}
    </div>
    <div>
      <div style="font-weight:600; color:#334155; margin-bottom:4px;">其他已绑定到同一 Story 的需求</div>
      ${duplicateLines || '<div class="muted">没有其他需求绑定到这个 Story</div>'}
    </div>`;
}

export async function previewRequirementStoryBinding() {
  const modal = document.getElementById('requirementStoryBindingModal');
  const input = document.getElementById('requirementStoryBindingInput');
  if (!modal || !input) return;
  const requirementId = Number(modal.dataset.requirementId || 0);
  if (!requirementId) return;
  const storyIdText = String(input.value || '').trim();
  const url = storyIdText
    ? `/requirements/${requirementId}/story-binding-preview?story_id=${encodeURIComponent(storyIdText)}`
    : `/requirements/${requirementId}/story-binding-preview`;
  try {
    const data = await (await api(url)).json();
    renderRequirementStoryBindingPreview(data);
  } catch (err) {
    const preview = document.getElementById('requirementStoryBindingPreview');
    if (preview) preview.innerHTML = `<div style="color:#dc2626;">预览失败：${err.message || '未知错误'}</div>`;
    window.showMessage && window.showMessage(err.message || '预览自动归集结果失败', 'error');
  }
}

export function clearRequirementStoryBinding() {
  const input = document.getElementById('requirementStoryBindingInput');
  if (input) input.value = '';
  const preview = document.getElementById('requirementStoryBindingPreview');
  if (preview) {
    preview.innerHTML = '<div class="muted">当前将保存为空绑定。保存后该需求不再自动归集 story 级 testcase 和 Bug。</div>';
  }
}

export async function saveRequirementStoryBinding() {
  const modal = document.getElementById('requirementStoryBindingModal');
  const input = document.getElementById('requirementStoryBindingInput');
  if (!modal || !input) return;
  const requirementId = Number(modal.dataset.requirementId || 0);
  if (!requirementId) return;
  const storyIdText = String(input.value || '').trim();
  const payload = { zentao_story_id: storyIdText ? Number(storyIdText) : null };
  try {
    await api(`/requirements/${requirementId}/story-binding`, {
      method: 'PUT',
      headers: window.H,
      body: payload,
    });
    window.showMessage && window.showMessage('Story 绑定已更新', 'success');
    closeRequirementStoryBindingModal();
    await loadDataOverview();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || 'Story 绑定更新失败', 'error');
  }
}

export async function saveUserTabPermissions() {
  const modal = document.getElementById('userTabPermissionModal');
  if (!modal) return;
  const userId = Number(modal.dataset.userId || 0);
  if (!userId) return;
  const allowedTabs = Array.from(modal.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value);
  try {
    await api(`/users/${userId}/tab-permissions`, {
      method: 'PUT',
      headers: window.H,
      body: { allowed_tabs: allowedTabs },
    });
    window.showMessage && window.showMessage('页面权限已更新', 'success');
    closeUserTabPermissionModal();
    await loadDataOverview();
    if (typeof window.loadUsers === 'function') await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '页面权限更新失败', 'error');
  }
}

export async function renameUserDisplayName(userId, currentDisplayName, username) {
  const next = await promptDialog({ icon: 'i-user', title: '修改显示名称', sub: `用户 ${username}`, label: '显示名称', value: currentDisplayName || username, maxlength: 64, okText: '保存' });
  if (!next) return;
  const clean = String(next).trim();
  if (!clean) return;
  try {
    await api(`/users/${userId}/display-name`, { method: 'PUT', headers: window.H, body: { display_name: clean } });
    window.showMessage && window.showMessage('用户显示名称已更新', 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '重命名失败', 'error');
  }
}

export async function editUserZentaoAccount(userId, currentAccount, username) {
  const next = await promptDialog({
    icon: 'i-plug', title: '设置禅道账号', sub: `用户 ${username}`,
    label: '禅道账号（account）', value: currentAccount || '', required: false,
    hint: '留空表示清除该用户的禅道账号映射。', okText: '保存',
  });
  if (next === null) return;  // 取消
  const clean = String(next).trim();
  try {
    await api(`/users/${userId}/zentao-account`, { method: 'PUT', headers: window.H, body: { zentao_account: clean || null } });
    window.showMessage && window.showMessage('禅道账号已更新', 'success');
    await loadDataOverview();
    await window.loadUsers();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '更新禅道账号失败', 'error');
  }
}

export async function removeVersion(id) {
  if (!(await confirmDialog({ danger: true, title: '删除版本（高危）', message: '删除版本会级联删除其下所有需求、用例和 Bug，且无法恢复。', okText: '删除版本' }))) return;
  await api('/versions/' + id, { method: 'DELETE' });
  window.showMessage && window.showMessage('版本已删除');
  await window.loadVersions();
  await loadDataOverview();
}

export async function removeReq(id) {
  if (!(await confirmDialog({ danger: true, title: '删除需求', message: '该需求及其用例、执行记录会一并删除。', okText: '删除需求' }))) return;
  await api('/requirements/' + id, { method: 'DELETE' });
  window.showMessage && window.showMessage('需求已删除');
  await loadDataOverview();
}

export async function removeBug(id) {
  if (!(await confirmDialog({ danger: true, title: '删除 Bug', message: '删除该 Bug 记录。', okText: '删除 Bug' }))) return;
  await api('/bugs/' + id, { method: 'DELETE' });
  window.showMessage && window.showMessage('Bug 已删除');
  await loadDataOverview();
}

export async function editVersion(id, no, type, parent) {
  const newNo = await promptDialog({ icon: 'i-build', title: '修改版本号', label: '版本号', value: no, okText: '保存' });
  if (!newNo) return;
  const software_id = Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);
  await api('/versions/' + id, {
    method: 'PUT',
    headers: window.H,
    body: { version_no: newNo, version_type: type, parent_id: parent, software_id: type === 'major' ? software_id : null },
  });
  window.showMessage && window.showMessage('版本已更新');
  await window.loadVersions();
  await loadDataOverview();
}

export async function editReq(id, z, title, major) {
  const values = await formDialog({
    icon: 'i-edit', title: '编辑需求', okText: '保存',
    fields: [
      { name: 'zNum', label: '需求编号', prefix: 'r#', value: z.replace('r#', ''), validate: (v) => (/^\d+$/.test(v) ? '' : '请输入数字编号') },
      { name: 't', label: '需求标题', value: title, maxlength: 255 },
    ],
  });
  if (!values) return;
  const { zNum, t } = values;
  await api('/requirements/' + id, { method: 'PUT', headers: window.H, body: { zentao_req_id: withPrefix('r#', zNum), title: t, major_version_id: major } });
  window.showMessage && window.showMessage('需求已更新');
  await loadDataOverview();
}

export async function editBug(id, b) {
  const num = await promptDialog({
    icon: 'i-bug', title: '修改 Bug 编号', label: 'Bug 编号', prefix: 'b#', value: b.replace('b#', ''),
    validate: (v) => (/^\d+$/.test(v) ? '' : '请输入数字编号'), okText: '保存',
  });
  if (!num) return;
  await api('/bugs/' + id + '?new_bug_id=' + encodeURIComponent(withPrefix('b#', num)), { method: 'PUT' });
  window.showMessage && window.showMessage('Bug已更新');
  await loadDataOverview();
}

export async function loadZtProjects() {
  const sel = document.getElementById('ztProjectSelect');
  if (!sel) return;
  sel.innerHTML = '<option value="">-- 加载中... --</option>';
  try {
    const res = await api('/zentao/projects');
    const projects = await res.json();
    if (!Array.isArray(projects) || projects.length === 0) {
      sel.innerHTML = '<option value="">-- 暂无可用项目（请先绑定禅道账号）--</option>';
      return;
    }
    sel.innerHTML = '<option value="">请选择禅道项目</option>' + projects.map((p) => `<option value="${p.id}">${p.name}</option>`).join('');
  } catch (err) {
    sel.innerHTML = '<option value="">-- 加载失败 --</option>';
    window.showMessage && window.showMessage(err.message || '加载禅道项目失败', 'error');
  }
}

export async function syncZtVersions() {
  const softwareId = Number(window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0);
  if (!softwareId) {
    window.showMessage && window.showMessage('请先在顶部选择软件产品', 'error');
    return;
  }
  const projectId = Number(document.getElementById('ztProjectSelect')?.value || 0);
  if (!projectId) {
    window.showMessage && window.showMessage('请选择禅道项目', 'error');
    return;
  }
  const syncMinor = document.getElementById('ztSyncMinorSelect')?.value !== '0';
  const btn = document.getElementById('ztSyncVersionsBtn');
  const resultEl = document.getElementById('ztSyncResult');
  if (btn) { btn.disabled = true; btn.textContent = '同步中...'; }
  if (resultEl) { resultEl.style.display = 'none'; resultEl.textContent = ''; }
  try {
    const softwareSelect = document.getElementById('softwareSwitch');
    const data = await postZtSync('/zentao/sync-versions',
      { software_id: softwareId, zentao_project_id: projectId, sync_minor: syncMinor },
      softwareSelect?.options[softwareSelect.selectedIndex]?.text || '当前软件');
    if (!data) return;
    const partial = data.failed?.length > 0;
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:${partial ? '#d97706' : '#16a34a'}; font-weight:bold;">${partial ? '⚠ 部分内容没有同步到' : '✅ 同步完成'}</span>　${escapeHtmlData(data.summary || '')}${ztSyncDetails(data)}`;
    }
    window.showMessage && window.showMessage((partial ? '部分内容没有同步到，可稍后重试：' : '版本同步完成：') + (data.summary || ''), partial ? 'error' : 'success');
    if (data.renamed_software && typeof window.loadSoftwares === 'function') {
      await window.loadSoftwares();
      loadSoftwareList();
    }
    await window.loadVersions();
    await loadDataOverview();
  } catch (err) {
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:#dc2626;">❌ 同步失败：${err.message || '未知错误'}</span>`;
    }
    window.showMessage && window.showMessage(err.message || '同步失败', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '开始同步'; }
  }
}

function renderZentaoBackgroundSyncResult(data) {
  const resultEl = document.getElementById('ztBackgroundSyncResult');
  const detailEl = document.getElementById('ztBackgroundSyncDetail');
  if (!resultEl || !detailEl) return;

  const total = Number(data?.total || 0);
  const success = Number(data?.success || 0);
  const failed = Number(data?.failed || 0);
  const modeText = data?.mode === 'nightly_full' ? '夜间全量对账' : '最近同步';
  resultEl.style.display = 'block';
  resultEl.innerHTML = failed > 0
    ? `<span style="color:#d97706; font-weight:bold;">⚠ ${modeText}已完成</span>　共 ${total} 个软件，成功 ${success}，失败 ${failed}`
    : `<span style="color:#16a34a; font-weight:bold;">✅ ${modeText}已完成</span>　共 ${total} 个软件，成功 ${success}，失败 ${failed}`;

  const items = Array.isArray(data?.items) ? data.items : [];
  const lines = items.map((item) => {
    if (!item?.ok) {
      return `- ${item.software_name || item.software_id}: 失败 - ${item.error || '未知错误'}`;
    }
    if (data?.mode === 'nightly_full') {
      const bugs = item.bugs || {};
      const cases = item.testcases || {};
      return `- ${item.software_name || item.software_id}: Bug远端 ${bugs.remote_total || 0} / 新增 ${bugs.created || 0} / 更新 ${bugs.updated || 0}；用例远端 ${cases.remote_total || 0} / 新增 ${cases.created || 0} / 更新 ${cases.updated || 0}`;
    }
    const bugs = item.result?.bugs || {};
    const cases = item.result?.testcases || {};
    return `- ${item.software_name || item.software_id}: 最近Bug ${bugs.remote_total || 0} / 新增 ${bugs.created || 0} / 更新 ${bugs.updated || 0}；最近用例 ${cases.remote_total || 0} / 新增 ${cases.created || 0} / 更新 ${cases.updated || 0}`;
  });

  (data?.renamed_softwares || []).forEach((x) => lines.unshift(`- 软件改名：${x.old} → ${x.name}`));
  detailEl.style.display = 'block';
  detailEl.textContent = lines.join('\n') || '本次没有返回明细。';
}

async function runZentaoBackgroundSync(url, buttonId) {
  const btn = document.getElementById(buttonId);
  const resultEl = document.getElementById('ztBackgroundSyncResult');
  const detailEl = document.getElementById('ztBackgroundSyncDetail');
  const originalText = btn?.textContent || '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = '执行中...';
  }
  if (resultEl) {
    resultEl.style.display = 'block';
    resultEl.innerHTML = '<span style="color:#2563eb;">正在执行后台同步任务...</span>';
  }
  if (detailEl) {
    detailEl.style.display = 'none';
    detailEl.textContent = '';
  }
  try {
    const response = await api(url, { method: 'POST', headers: window.H });
    const data = await response.json();
    renderZentaoBackgroundSyncResult(data);
    window.showMessage && window.showMessage('后台同步任务执行完成', 'success');
  } catch (err) {
    if (resultEl) {
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<span style="color:#dc2626;">❌ 执行失败：${err.message || '未知错误'}</span>`;
    }
    if (detailEl) {
      detailEl.style.display = 'none';
      detailEl.textContent = '';
    }
    window.showMessage && window.showMessage(err.message || '后台同步任务执行失败', 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }
}

export async function runZentaoRecentSync() {
  return runZentaoBackgroundSync('/workbench/admin/run-recent-sync', 'ztRunRecentSyncBtn');
}

export async function runZentaoNightlyFullSync() {
  return runZentaoBackgroundSync('/workbench/admin/run-nightly-full-sync', 'ztRunNightlyFullSyncBtn');
}

function escapeHtmlData(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const versionDiffState = {
  majorId: 0,
  data: null,
  selectedActions: new Map(), // key → action object
};

function fillVersionDiffMajorSelect() {
  const sel = document.getElementById('ztVersionDiffMajorSelect');
  if (!sel) return;
  const prev = sel.value || '';
  const majors = (window.versions || []).filter((v) => v.version_type === 'major');
  if (!majors.length) {
    sel.innerHTML = '<option value="">暂无大版本</option>';
    return;
  }
  sel.innerHTML = '<option value="">请选择</option>' + majors.map((m) => `<option value="${m.id}">${escapeHtmlData(m.version_no)}</option>`).join('');
  if (prev && majors.some((m) => String(m.id) === prev)) sel.value = prev;
}

export async function openVersionDiffModal() {
  fillVersionDiffMajorSelect();
  const sel = document.getElementById('ztVersionDiffMajorSelect');
  const majorId = Number(sel?.value || 0);
  if (!majorId) {
    window.showMessage && window.showMessage('请先选择本地大版本', 'error');
    return;
  }
  versionDiffState.majorId = majorId;
  versionDiffState.data = null;
  versionDiffState.selectedActions = new Map();
  const area = document.getElementById('ztVersionDiffArea');
  if (area) area.innerHTML = '<div class="muted">对账中...</div>';
  try {
    const res = await api(`/api/admin/versions/compare?major_version_id=${majorId}`);
    const data = await res.json();
    versionDiffState.data = data;
    renderVersionDiff();
  } catch (err) {
    if (area) area.innerHTML = `<div style="color:#dc2626;">对账失败：${escapeHtmlData(err.message || '未知错误')}</div>`;
  }
}

function renderVersionDiff() {
  const area = document.getElementById('ztVersionDiffArea');
  if (!area) return;
  const data = versionDiffState.data;
  if (!data) { area.innerHTML = ''; return; }

  const headerBits = [];
  if (data.major) headerBits.push(`大版本 <b>${escapeHtmlData(data.major.version_no)}</b>`);
  if (data.execution) headerBits.push(`禅道执行 <b>${escapeHtmlData(data.execution.name || data.execution.id)}</b>`);
  const errors = Array.isArray(data.errors) ? data.errors : [];
  const errorHtml = errors.length ? `<div style="color:#b45309; margin-bottom:8px;">⚠ ${errors.map(escapeHtmlData).join('；')}</div>` : '';

  const diff = data.diff || {};
  const onlyLocal = diff.only_local || [];
  const onlyRemote = diff.only_remote || [];
  const matched = diff.matched || [];
  const placeholders = diff.remote_placeholders || [];

  const localList = onlyLocal.map((row) => {
    const key = `del:${row.id}`;
    const checked = versionDiffState.selectedActions.has(key) ? 'checked' : '';
    return `
      <tr>
        <td><input type="checkbox" data-action-key="${key}" data-action-kind="delete_local" data-version-id="${row.id}" ${checked}></td>
        <td>${escapeHtmlData(row.version_no)}</td>
        <td class="muted">${row.zentao_build_id || '-'}</td>
      </tr>`;
  }).join('');

  const remoteList = onlyRemote.map((row) => {
    const key = `imp:${row.id}`;
    const checked = versionDiffState.selectedActions.has(key) ? 'checked' : '';
    return `
      <tr>
        <td><input type="checkbox" data-action-key="${key}" data-action-kind="import_from_zentao" data-build-id="${row.id}" ${checked}></td>
        <td>${escapeHtmlData(row.normalized_name)}</td>
        <td class="muted">${row.id}</td>
      </tr>`;
  }).join('');

  const matchedList = matched.map((p) => {
    const tone = p.name_mismatch ? '#d97706' : '#16a34a';
    const label = p.name_mismatch ? '名字差异' : '一致';
    return `<tr>
      <td>${escapeHtmlData(p.local.version_no)}</td>
      <td>${escapeHtmlData(p.remote.normalized_name)}</td>
      <td style="color:${tone};">${label}</td>
    </tr>`;
  }).join('');

  area.innerHTML = `
    ${errorHtml}
    <div style="font-size:13px; color:#475569; margin-bottom:10px;">${headerBits.join(' · ')}</div>
    <div class="row" style="gap:16px; flex-wrap:wrap;">
      <div style="flex:1; min-width:280px;">
        <div style="font-weight:600; margin-bottom:6px;">本地有 / 禅道无（建议删除本地）</div>
        ${onlyLocal.length ? `<table style="width:100%; font-size:13px;"><thead><tr><th></th><th>本地版本号</th><th>build_id</th></tr></thead><tbody>${localList}</tbody></table>` : '<div class="muted">无差异</div>'}
      </div>
      <div style="flex:1; min-width:280px;">
        <div style="font-weight:600; margin-bottom:6px;">禅道有 / 本地无（建议补到本地）</div>
        ${onlyRemote.length ? `<table style="width:100%; font-size:13px;"><thead><tr><th></th><th>禅道 build 名</th><th>build_id</th></tr></thead><tbody>${remoteList}</tbody></table>` : '<div class="muted">无差异</div>'}
      </div>
    </div>
    <div style="margin-top:14px;">
      <details>
        <summary style="cursor:pointer; color:#475569;">已对齐（${matched.length}）${placeholders.length ? ` · 占位 build ${placeholders.length}` : ''}</summary>
        ${matched.length ? `<table style="width:100%; font-size:12px; margin-top:6px;"><thead><tr><th>本地</th><th>禅道</th><th>状态</th></tr></thead><tbody>${matchedList}</tbody></table>` : '<div class="muted" style="margin-top:6px;">暂无</div>'}
      </details>
    </div>
    <div class="row" style="justify-content:flex-end; gap:8px; margin-top:14px;">
      <button class="secondary" onclick="openVersionDiffModal()">刷新对账</button>
      <button onclick="applyVersionDiff()">应用选中差异</button>
    </div>
  `;

  area.querySelectorAll('input[type=checkbox][data-action-key]').forEach((el) => {
    el.addEventListener('change', () => {
      const key = el.getAttribute('data-action-key');
      const kind = el.getAttribute('data-action-kind');
      if (el.checked) {
        const action = kind === 'delete_local'
          ? { action: 'delete_local', version_id: Number(el.getAttribute('data-version-id')) }
          : { action: 'import_from_zentao', zentao_build_id: Number(el.getAttribute('data-build-id')) };
        versionDiffState.selectedActions.set(key, action);
      } else {
        versionDiffState.selectedActions.delete(key);
      }
    });
  });
}

export async function applyVersionDiff() {
  const actions = Array.from(versionDiffState.selectedActions.values());
  if (!actions.length) {
    window.showMessage && window.showMessage('请先勾选要应用的差异', 'error');
    return;
  }
  if (!(await confirmDialog({ icon: 'i-wrench', title: '应用版本差异修复', message: `将应用所选的 ${actions.length} 条修复。`, okText: `应用 ${actions.length} 条` }))) return;
  try {
    const res = await api(`/api/admin/versions/apply-diff?major_version_id=${versionDiffState.majorId}`, {
      method: 'POST',
      headers: window.H,
      body: { actions },
    });
    const data = await res.json();
    const bits = [
      `删除本地 ${data.deleted_local?.length || 0}`,
      `补录本地 ${data.imported_local?.length || 0}`,
    ];
    if (data.errors?.length) bits.push(`告警 ${data.errors.length}`);
    window.showMessage && window.showMessage('对账完成：' + bits.join('，'), data.errors?.length ? 'info' : 'success');
    versionDiffState.selectedActions = new Map();
    await window.loadVersions();
    await loadDataOverview();
    await openVersionDiffModal();
  } catch (err) {
    window.showMessage && window.showMessage(err.message || '应用差异失败', 'error');
  }
}

window.OmniQADataTab = {
  createSoftware,
  createVersion,
  createUser,
  createReq,
  handleReqFileSelect,
  parseExcelArray,
  cancelImport,
  confirmImport,
  loadDataOverview,
  loadRequirementLinkLogs,
  setDataView,
  setDataViewBatch,
  expandAllMajorBodies,
  renderDataOverview,
  toggleRole,
  toggleTeamMember,
  departUser,
  undoDepartUser,
  removeUser,
  renameUserDisplayName,
  editUserZentaoAccount,
  removeVersion,
  removeReq,
  removeBug,
  editVersion,
  editReq,
  editBug,
  toggleMajorBody,
  loadZtProjects,
  syncZtVersions,
  loadCreateSoftwareZtProjects,
  createSoftwareFromZentao,
  loadSoftwareList,
  deleteSoftware,
  lastDeletedSoftwareId: () => dmLastDeletedSoftware,
  runZentaoRecentSync,
  runZentaoNightlyFullSync,
  openRequirementStoryBindingModal,
  closeRequirementStoryBindingModal,
  previewRequirementStoryBinding,
  clearRequirementStoryBinding,
  saveRequirementStoryBinding,
  openUserTabPermissionModal,
  closeUserTabPermissionModal,
  saveUserTabPermissions,
  openVersionDiffModal,
  applyVersionDiff,
  fillVersionDiffMajorSelect,
};

window.toggleMajorBody = toggleMajorBody;
window.loadZtProjects = loadZtProjects;
window.syncZtVersions = syncZtVersions;
window.loadCreateSoftwareZtProjects = loadCreateSoftwareZtProjects;
window.createSoftwareFromZentao = createSoftwareFromZentao;
window.deleteSoftware = deleteSoftware;
window.runZentaoRecentSync = runZentaoRecentSync;
window.runZentaoNightlyFullSync = runZentaoNightlyFullSync;
window.openRequirementStoryBindingModal = openRequirementStoryBindingModal;
window.closeRequirementStoryBindingModal = closeRequirementStoryBindingModal;
window.previewRequirementStoryBinding = previewRequirementStoryBinding;
window.clearRequirementStoryBinding = clearRequirementStoryBinding;
window.saveRequirementStoryBinding = saveRequirementStoryBinding;
window.openUserTabPermissionModal = openUserTabPermissionModal;
window.closeUserTabPermissionModal = closeUserTabPermissionModal;
window.saveUserTabPermissions = saveUserTabPermissions;
window.openVersionDiffModal = openVersionDiffModal;
window.applyVersionDiff = applyVersionDiff;
