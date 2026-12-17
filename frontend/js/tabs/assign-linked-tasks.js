import { api } from '../api.js';
import { state } from '../state.js';
import { escapeHtml } from '../utils.js?v=20261126-hc-1';
import { avatarHtml } from './assign-owners.js?v=20261217-mo-2';

// 关联任务管理（2026-12-17 多人负责改版）：需求下每条禅道测试任务一张卡片，
// 各自修改指派人和预计起止、各自保存，互不影响。
const h = value => escapeHtml(String(value ?? ''));
const statusNames = { wait: '未开始', doing: '进行中', changed: '进行中', pause: '已暂停', done: '已完成', closed: '已关闭' };
const tone = s => (['done', 'closed'].includes(s) ? 'done' : ['doing', 'changed'].includes(s) ? 'active' : s === 'pause' ? 'paused' : 'idle');
let sequence = 0;
const context = () => `${window.currentSoftwareId || localStorage.getItem('currentSoftwareId') || 0}:${document.getElementById('assignMajorSelect')?.value || 0}`;

function taskCard(t, users) {
  const owner = t.bound_owner;
  const role = owner ? (owner.is_primary ? '主负责人' : '协同负责人') : '未绑定负责人';
  const assignee = t.assigned_to_realname || t.assigned_to || '未指派';
  const options = users.filter(u => u.is_active !== false && !u.left_at && u.zentao_account)
    .map(u => `<option value="${Number(u.id)}">${h(u.display_name || u.username)}</option>`).join('');
  return `<form class="lt-card" data-task-card="${Number(t.task_id)}">
    <div class="lt-card-head">
      ${owner ? avatarHtml(owner.user_id) : '<span class="as-av is-ghost" aria-hidden="true">?</span>'}
      <div class="lt-card-who"><strong>${h(owner?.name || '其他关联任务')}</strong><span class="lt-role${owner?.is_primary ? ' is-lead' : ''}">${role}</span></div>
      <span class="lt-status" data-tone="${tone(t.status)}">${h(statusNames[t.status] || t.status || '待同步')}</span>
    </div>
    <div class="lt-card-task"><span class="as-task-id">#${Number(t.task_id)}</span><span class="lt-task-name" title="${h(t.name)}">${h(t.name)}</span></div>
    <div class="lt-card-meta">当前指派 <b>${h(assignee)}</b>${t.consumed ? ` · 已消耗 ${Number(t.consumed)}h` : ''}${t.finished_by_realname ? ` · 完成人 ${h(t.finished_by_realname)}` : ''}</div>
    <div class="lt-fields">
      <label class="lt-field lt-field--owner"><span>指派给</span><select data-owner><option value="">保持当前指派</option>${options}</select></label>
      <label class="lt-field"><span>预计开始</span><input type="date" data-start value="${h(t.est_started || '')}"></label>
      <label class="lt-field"><span>预计结束</span><input type="date" data-deadline value="${h(t.deadline || '')}"></label>
      <button type="submit" class="lt-save">保存</button>
    </div>
    <div class="lt-result" role="status" data-result></div>
  </form>`;
}

export async function openAssignLinkedTasks(reqId) {
  const req = (state.assignReqs || []).find(r => Number(r.id) === Number(reqId));
  if (!req) return;
  const captured = context(), request = ++sequence;
  document.getElementById('assignLinkedTasksDialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'assignLinkedTasksDialog';
  dialog.className = 'assign-result-modal qa-linked-task-dialog lt-dialog';
  dialog.setAttribute('aria-label', '管理关联任务');
  dialog.innerHTML = `<div class="assign-result-heading"><h3>管理关联任务</h3><button type="button" class="secondary" data-close>关闭</button></div>
    <p class="lt-req"><span class="as-req-id">${h(req.zentao_req_id)}</span>${h(req.title)}</p>
    <div data-content role="status" class="lt-loading">正在同步关联测试任务…</div>`;
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { if (request === sequence) sequence++; });
  document.body.appendChild(dialog);
  dialog.showModal();
  const valid = () => request === sequence && captured === context() && dialog.open;
  let changed = false;
  dialog.addEventListener('close', () => { if (changed) window.OmniQAAssignTab?.loadAssignBoard({ skipSync: true }); });
  try {
    const data = await (await api(`/requirements/${Number(reqId)}/linked-tasks?refresh=true`)).json();
    if (!valid()) { dialog.close(); return; }
    // 主负责人的任务在前，其次协同负责人，最后是未绑定负责人的其他关联任务
    const rank = t => (t.bound_owner ? (t.bound_owner.is_primary ? 0 : 1) : 2);
    const tasks = (data.tasks || []).slice().sort((a, b) => rank(a) - rank(b) || a.task_id - b.task_id);
    const waiting = data.owners_without_task || [];
    const content = dialog.querySelector('[data-content]');
    content.classList.remove('lt-loading');
    const users = window.users || state.users || [];
    const notice = data.refreshed?.ok === false ? `<p class="lt-notice" role="status">同步失败，当前展示已缓存任务：${h(data.refreshed.error || '请稍后重试')}</p>` : '';
    const pending = waiting.length ? `<div class="lt-pending"><b>待创建子任务</b>${waiting.map(o => `<span class="lt-pending-who">${avatarHtml(o.user_id)}${h(o.name)}</span>`).join('')}<span class="lt-pending-hint">勾选该需求后点「更新禅道任务」即可为其创建</span></div>` : '';
    if (!tasks.length) {
      content.innerHTML = `${notice}${pending}<div class="lt-empty">暂无可修改的关联测试任务。请确认任务已关联当前需求与当前版本。</div>`;
      return;
    }
    content.innerHTML = `${notice}<div class="lt-summary">共 ${tasks.length} 条测试任务${tasks.length > 1 ? '，每条可单独修改指派人和预计起止' : ''}</div>${pending}
      <div class="lt-list">${tasks.map(t => taskCard(t, users)).join('')}</div>
      <p class="lt-foot">这里只修改禅道任务本身；增减需求负责人请在分配表的「负责人」中设置后发布。</p>`;
    content.querySelectorAll('form[data-task-card]').forEach(form => {
      const task = tasks.find(t => t.task_id === Number(form.dataset.taskCard));
      const ownerSelect = form.querySelector('[data-owner]');
      const start = form.querySelector('[data-start]'), deadline = form.querySelector('[data-deadline]');
      const result = form.querySelector('[data-result]');
      const current = users.find(u => u.zentao_account && u.zentao_account.toLowerCase() === (task.assigned_to || '').toLowerCase());
      if (current) ownerSelect.value = String(current.id);
      form.onsubmit = async event => {
        event.preventDefault();
        if (!valid()) { dialog.close(); return; }
        result.className = 'lt-result';
        if (!!start.value !== !!deadline.value || (start.value && start.value > deadline.value)) {
          result.classList.add('is-error');
          result.textContent = '请填写完整、有效的预计起止日期，开始日期不能晚于结束日期'; return;
        }
        const body = {};
        const owner = users.find(u => Number(u.id) === Number(ownerSelect.value));
        if (owner && (owner.zentao_account || '').toLowerCase() !== (task.assigned_to || '').toLowerCase()) body.owner_id = owner.id;
        if (start.value && (start.value !== (task.est_started || '') || deadline.value !== (task.deadline || ''))) {
          body.task_start_date = start.value; body.task_deadline = deadline.value;
        }
        if (!Object.keys(body).length) { result.textContent = '没有需要保存的修改'; return; }
        form.querySelectorAll('input,select,button').forEach(el => { el.disabled = true; });
        result.textContent = `正在保存任务 #${task.task_id}…`;
        try {
          const saved = await (await api(`/requirements/${Number(reqId)}/linked-tasks/${task.task_id}`, { method: 'PUT', body })).json();
          if (!valid()) return;
          changed = true;
          if (!saved.ok) {
            result.classList.add('is-error');
            result.textContent = `${saved.results?.assignment?.ok ? '任务改派已生效；' : ''}${saved.results?.dates?.reason || '部分修改未完成，请刷新后核实'}`;
            return;
          }
          if (body.owner_id) task.assigned_to = owner.zentao_account;
          if (body.task_start_date) { task.est_started = body.task_start_date; task.deadline = body.task_deadline; }
          result.classList.add('is-ok');
          result.textContent = '已保存';
          if (body.owner_id) form.querySelector('.lt-card-meta b').textContent = owner.display_name || owner.username;
          window.showMessage?.(`任务 #${task.task_id} 已更新`, 'success');
        } catch (err) {
          if (valid()) { result.classList.add('is-error'); result.textContent = err.message || '保存失败，请重试'; }
        } finally {
          form.querySelectorAll('input,select,button').forEach(el => { el.disabled = false; });
        }
      };
    });
  } catch (err) {
    if (valid()) dialog.querySelector('[data-content]').textContent = err.message || '关联任务加载失败';
  }
}

window.openAssignLinkedTasks = openAssignLinkedTasks;
