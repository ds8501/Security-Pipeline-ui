const API_BASE = (typeof window !== 'undefined' && window.SECGATE_API_BASE) || 'http://localhost:8080/api';
const $ = (id) => document.getElementById(id);

let scans = [];
let gate1Runs = [];
let selectedScanId = null;
let selectedFindingIdx = 0;
let poller = null;
let gate1Poller = null;
let gate1Run = null;
let showAllRuns = false;
let elapsedTimer = null;
const doneMs = {};

/* ---------- helpers ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function fmtTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function fmtDuration(ms) {
  if (ms == null || isNaN(ms) || ms < 0) return '—';
  const t = Math.floor(ms / 1000);
  const h = String(Math.floor(t / 3600)).padStart(2, '0');
  const m = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  const s = String(t % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}
function shortRepo(url) {
  if (!url) return 'repo';
  return url.replace(/\.git$/, '').split('/').filter(Boolean).pop() || url;
}
function verdictBadge(v) {
  const val = (v || 'PENDING').toUpperCase();
  if (val === 'PASS' || val === 'SUCCESS') return { cls: 'pass', label: 'PASSED' };
  if (['PENDING', 'CANCELLED', 'QUEUED'].includes(val)) return { cls: 'pending', label: val };
  if (val === 'BLOCKED') return { cls: 'blocked', label: 'FAILED' };
  if (['FAILURE', 'ERROR', 'FAIL'].includes(val)) return { cls: 'blocked', label: 'FAILED' };
  return { cls: 'pending', label: val };
}
function isRunningStatus(status) {
  return ['QUEUED', 'RUNNING', 'PENDING', 'IN_PROGRESS'].includes((status || '').toUpperCase());
}
function parseChecks(log) {
  const map = {};
  (log || []).forEach((entry) => {
    const m = /^(.*?):\s*(PENDING|PASS|FAIL|ERROR)\s*(?:-\s*(.*))?$/i.exec(entry);
    if (m) map[m[1].trim()] = { status: m[2].toUpperCase(), details: (m[3] || '').trim() };
  });
  return map;
}

/* ---------- normalized run model ---------- */
function normScan(s) {
  const checks = Object.entries(parseChecks(s.log)).map(([name, c]) => ({
    name, status: c.status, details: c.details,
  }));
  return {
    key: 'scan-' + s.id,
    raw: s,
    status: (s.status || '').toUpperCase(),
    verdict: s.verdict,
    createdAt: s.createdAt,
    durationMs: doneMs[s.id] != null ? doneMs[s.id] : null,
    checks,
    findings: s.findings || [],
  };
}
function normGate1(run) {
  const checks = (run.checks || []).map((c) => {
    const v = (c.conclusion || c.status || 'PENDING').toUpperCase();
    const status = ['SUCCESS', 'PASS'].includes(v) ? 'PASS'
      : (['FAILURE', 'FAIL', 'BLOCKED', 'ERROR'].includes(v) ? 'FAIL' : 'PENDING');
    return { name: c.name, status, details: String(c.details || c.status || '') };
  });
  return {
    key: 'gate1-' + run.id,
    raw: run,
    status: (run.status || '').toUpperCase(),
    verdict: run.conclusion,
    createdAt: run.startedAt || run.createdAt || new Date().toISOString(),
    durationMs: run.durationMs != null ? run.durationMs : null,
    checks,
    findings: [],
  };
}
function selectedScan() {
  return scans.find((s) => s.id === selectedScanId) || scans[0] || null;
}
function currentRun() {
  if (gate1Run) return gate1Run;
  const s = selectedScan();
  return s ? normScan(s) : null;
}
function setRunMessage(message, type = 'info') {
  const el = $('run-message');
  el.textContent = message;
  el.className = `run-message ${type}`;
  el.hidden = !message;
}
function setRunBusy(busy) {
  $('run-btn').disabled = busy;
  $('run-btn').textContent = busy ? 'Starting…' : '▶ Run Tests';
}

/* ---------- tools & frameworks ---------- */
const TOOLS = {
  gate2: [
    ['🔎', 'ripgrep', 'Secret & hotspot sweep'],
    ['🌳', 'tree-sitter', 'AST diff parsing'],
    ['🧠', 'LLM Guard', 'Prompt-injection check'],
    ['🤖', 'AI Review', 'OWASP layers L2–L6'],
    ['🎯', 'Red Team', 'nuclei DAST probes'],
    ['✅', 'Semgrep', 'Finding proof sandbox'],
    ['⚖️', 'OPA Policy', 'Final verdict engine'],
  ],
  gate1: [
    ['🛡️', 'Semgrep', 'SAST security audit'],
    ['🔑', 'Gitleaks', 'Committed secrets scan'],
    ['📦', 'osv-scanner', 'Dependency vulns'],
    ['🐳', 'Trivy', 'FS / IaC / secrets'],
    ['🧾', 'Syft', 'CycloneDX SBOM'],
    ['🤖', 'actionlint', 'Workflow lint'],
    ['🧿', 'zizmor', 'CI/CD workflow audit'],
  ],
};
const TOOLS_COLLAPSED = 6;
let toolsExpanded = false;
function renderTools() {
  const items = TOOLS[selectedGate()] || TOOLS.gate2;
  const visible = toolsExpanded ? items : items.slice(0, TOOLS_COLLAPSED);
  let html = visible.map(([ic, name, sub]) => `
    <div class="tool-chip">
      <div class="tool-ic">${ic}</div>
      <div class="tool-txt">
        <div class="tool-name">${name}</div>
        <div class="tool-sub">${sub}</div>
      </div>
    </div>`).join('');
  if (items.length > TOOLS_COLLAPSED) {
    const hiddenCount = items.length - TOOLS_COLLAPSED;
    html += `<button type="button" class="tool-chip tool-more">${toolsExpanded ? 'Show less' : `+ ${hiddenCount} more`}</button>`;
  }
  $('tools-row').innerHTML = html;
  const moreBtn = $('tools-row').querySelector('.tool-more');
  if (moreBtn) moreBtn.addEventListener('click', () => { toolsExpanded = !toolsExpanded; renderTools(); });
}

/* ---------- 3. test execution steps ---------- */
function renderExec(run) {
  const box = $('exec-steps');
  if (!run || !run.checks.length) {
    box.innerHTML = '<p class="empty">No run selected. Start a run or pick one under "Recent Test Runs".</p>';
    return;
  }
  const running = isRunningStatus(run.status);
  let spinUsed = false;
  box.innerHTML = run.checks.map((c) => {
    const failed = c.status === 'FAIL' || c.status === 'ERROR';
    let ic, cls, pill;
    if (c.status === 'PASS') { ic = '✓'; cls = 'pass'; pill = 'pass'; }
    else if (failed) { ic = '✕'; cls = 'fail'; pill = 'fail'; }
    else if (running && !spinUsed) { ic = '<span class="spin">↻</span>'; cls = 'run'; pill = 'pending'; spinUsed = true; }
    else { ic = '○'; cls = 'pend'; pill = 'pending'; }
    return `
      <div class="exec-row">
        <div class="exec-ic ${cls}">${ic}</div>
        <div class="exec-name">${esc(c.name)}</div>
        <span class="status-pill ${pill}">${c.status}</span>
        ${c.details ? `<div class="exec-detail">${esc(c.details)}</div>` : ''}
      </div>`;
  }).join('');
}

/* ---------- 4. report summary ---------- */
function stopElapsed() {
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
}
function startElapsed(run) {
  stopElapsed();
  if (!run.createdAt) return;
  const tick = () => {
    $('run-total-time').textContent = fmtDuration(Date.now() - new Date(run.createdAt).getTime());
  };
  tick();
  elapsedTimer = setInterval(tick, 1000);
}
function sumCard(ic, cls, label, num, pct, pctCls) {
  return `
    <div class="sum-card">
      <div class="sum-ic ${cls}">${ic}</div>
      <div>
        <div class="sum-label">${label}</div>
        <div class="sum-line"><span class="sum-num">${num}</span>${pct ? `<span class="sum-pct ${pctCls}">${pct}</span>` : ''}</div>
      </div>
    </div>`;
}
function renderSummary(run) {
  const badge = $('run-badge');
  if (!run) {
    stopElapsed();
    badge.className = 'badge pending'; badge.textContent = '—';
    $('run-started').textContent = '';
    $('run-total-time').textContent = '—';
    $('summary-cards').innerHTML = [
      sumCard('▦', 'purple', 'Total Checks', '—'),
      sumCard('✓', 'green', 'Passed', '—'),
      sumCard('✕', 'red', 'Failed', '—'),
      sumCard('⏭', 'amber', 'Skipped', '—'),
      sumCard('🛡', 'blue', 'Findings', '—'),
    ].join('');
    $('stack-bar').hidden = true;
    return;
  }

  const running = isRunningStatus(run.status);
  if (running) {
    badge.className = 'badge running';
    badge.textContent = 'RUNNING';
    startElapsed(run);
  } else {
    stopElapsed();
    const b = verdictBadge(run.verdict);
    badge.className = `badge ${b.cls}`;
    badge.textContent = b.label;
    $('run-total-time').textContent = fmtDuration(run.durationMs);
  }
  $('run-started').textContent = run.createdAt
    ? 'Started at ' + new Date(run.createdAt).toLocaleString([], { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short', year: 'numeric' })
    : '';

  const total = run.checks.length;
  const pass = run.checks.filter((c) => c.status === 'PASS').length;
  const fail = run.checks.filter((c) => c.status === 'FAIL' || c.status === 'ERROR').length;
  const skip = total - pass - fail;
  const findings = run.findings || [];
  const confirmed = findings.filter((f) => (f.proofStatus || '').toUpperCase() === 'CONFIRMED').length;
  const pct = (n) => (total ? Math.round((n / total) * 100) + '%' : '—');

  $('summary-cards').innerHTML = [
    sumCard('▦', 'purple', 'Total Checks', total),
    sumCard('✓', 'green', 'Passed', pass, pct(pass), 'green'),
    sumCard('✕', 'red', 'Failed', fail, pct(fail), 'red'),
    sumCard('⏭', 'amber', 'Skipped', skip, pct(skip), 'amber'),
    sumCard('🛡', 'blue', 'Findings', findings.length, confirmed ? confirmed + ' confirmed' : '', 'blue'),
  ].join('');

  const bar = $('stack-bar');
  if (!total) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = [
    pass ? `<span class="seg-pass" style="width:${(pass / total) * 100}%"></span>` : '',
    fail ? `<span class="seg-fail" style="width:${(fail / total) * 100}%"></span>` : '',
    skip ? `<span class="seg-skip" style="width:${(skip / total) * 100}%"></span>` : '',
  ].join('');
}

/* ---------- tab panels ---------- */
function pillCls(status) {
  return status === 'PASS' ? 'pass' : (['FAIL', 'ERROR'].includes(status) ? 'fail' : 'pending');
}
function renderSuites(run) {
  const body = $('suites-body');
  if (!run || !run.checks.length) {
    body.innerHTML = '<tr><td colspan="3" class="empty">No results yet.</td></tr>';
    return;
  }
  body.innerHTML = run.checks.map((c) => `
    <tr>
      <td>${esc(c.name)}</td>
      <td><span class="status-pill ${pillCls(c.status)}">${c.status}</span></td>
      <td class="detail-cell">${esc(c.details || '')}</td>
    </tr>`).join('');
}
function renderLogs(run) {
  const el = $('logs-view');
  if (!run) { el.textContent = 'No logs yet.'; return; }
  const lines = (run.rawLog && run.rawLog.length) ? run.rawLog
    : run.checks.map((c) => `${c.name}: ${c.status}${c.details ? ' - ' + c.details : ''}`);
  el.textContent = lines.length ? lines.join('\n') : 'No logs yet.';
}
function renderFindings(findings) {
  const rowsHtml = (withSelection) => {
    if (!findings.length) return '<tr><td colspan="3" class="empty">No findings for this run.</td></tr>';
    return findings.map((f, i) => `
      <tr data-idx="${i}" class="${withSelection && i === selectedFindingIdx ? 'selected' : ''}">
        <td>${esc(f.title || 'Finding')}</td>
        <td><span class="badge ${['HIGH', 'CRITICAL'].includes((f.severity || '').toUpperCase()) ? 'blocked' : 'pending'}">${esc(f.severity || '—')}</span></td>
        <td>${esc(f.file || '—')}${f.line ? ':' + f.line : ''}</td>
      </tr>`).join('');
  };
  $('fails-body').innerHTML = rowsHtml(true);
  $('sec-body').innerHTML = rowsHtml(false);
  document.querySelectorAll('#fails-body tr[data-idx]').forEach((tr) =>
    tr.addEventListener('click', () => { selectedFindingIdx = Number(tr.dataset.idx); renderFindings(findings); }));
  renderDetail(findings[selectedFindingIdx] || findings[0] || null);
}
function renderDetail(f) {
  const el = $('detail');
  if (!f) {
    el.innerHTML = '<p class="empty">Select a finding to see details.</p>';
    $('detail-status').textContent = '';
    return;
  }
  $('detail-status').textContent = f.proofStatus || '';
  el.innerHTML = `
    <h3>${esc(f.title || 'Finding')}</h3>
    <div class="meta">${esc(f.severity || '—')} · ${esc(f.file || '—')}${f.line ? ':' + f.line : ''} · ${esc(f.cwe || 'CWE-?')} · ${esc(f.owasp || '')}</div>
    <p>${esc(f.description || 'No description.')}</p>
    <div class="code">${esc(f.proof || 'Proof pending.')}</div>
    <div class="fix"><strong>Suggested fix:</strong> ${esc(f.fix || 'Review the affected code path.')}</div>`;
}

/* ---------- recent runs ---------- */
function renderRuns() {
  const body = $('runs-body');
  const recentRuns = [
    ...scans.map((scan) => ({
      type: 'scan', id: scan.id, label: `Gate 2 #${scan.id}`, repoUrl: scan.repoUrl,
      branch: scan.branch, status: scan.status, verdict: scan.verdict, createdAt: scan.createdAt,
    })),
    ...gate1Runs.map((run) => ({
      type: 'gate1', id: run.id, label: `Gate 1 #${run.id}`, repoUrl: run.repoUrl,
      branch: run.ref, status: run.status, verdict: run.conclusion, createdAt: run.createdAt,
    })),
  ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (!recentRuns.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">No runs yet — enter details above and click "Run Tests".</td></tr>';
    return;
  }
  const list = showAllRuns ? recentRuns : recentRuns.slice(0, 8);
  body.innerHTML = list.map((run) => {
    const b = verdictBadge(run.verdict);
    const running = isRunningStatus(run.status);
    const selected = run.type === 'scan'
      ? run.id === selectedScanId && !gate1Run
      : gate1Run && gate1Run.raw.id === run.id;
    return `<tr data-type="${run.type}" data-id="${run.id}" class="${selected ? 'selected' : ''}">
      <td>${esc(run.label)}</td>
      <td>${esc(shortRepo(run.repoUrl))}</td>
      <td>${esc(run.branch || 'main')}</td>
      <td><span class="badge ${running ? 'running' : b.cls}">${running ? 'RUNNING' : b.label}</span></td>
      <td>${fmtTime(run.createdAt)}</td>
    </tr>`;
  }).join('');
  body.querySelectorAll('tr[data-id]').forEach((tr) =>
    tr.addEventListener('click', () => {
      const id = Number(tr.dataset.id);
      if (tr.dataset.type === 'gate1') {
        selectGate1Run(id);
      } else {
        selectScan(id);
        openScanModal(id);
      }
    }));
  $('view-all-runs').textContent = showAllRuns ? 'Show fewer runs' : 'View all runs →';
}
function selectScan(id) {
  gate1Run = null;
  selectedScanId = id;
  selectedFindingIdx = 0;
  renderAll();
}
function selectGate1Run(id) {
  const run = gate1Runs.find((item) => item.id === id);
  if (!run) return;
  gate1Run = normGate1(run);
  selectedFindingIdx = 0;
  renderAll();
}

/* ---------- master render ---------- */
function renderAll() {
  const run = currentRun();
  renderExec(run);
  renderSummary(run);
  renderSuites(run);
  renderLogs(run);
  renderFindings(run ? run.findings : []);
  renderRuns();
  $('stop-scan-btn').hidden = !(run && !gate1Run && isRunningStatus(run.status));
}

/* ---------- loading / polling ---------- */
async function loadScans() {
  const [scanResult, gate1Result] = await Promise.allSettled([
    fetch(`${API_BASE}/scans`).then((res) => res.ok ? res.json() : Promise.reject(new Error(res.status))),
    fetch(`${API_BASE}/gate1`).then((res) => res.ok ? res.json() : Promise.reject(new Error(res.status))),
  ]);
  scans = scanResult.status === 'fulfilled' ? scanResult.value : [];
  gate1Runs = gate1Result.status === 'fulfilled' ? gate1Result.value : [];
  if (!selectedScanId && scans.length) selectedScanId = scans[0].id;
  renderAll();
}
function pollScan(id) {
  if (poller) clearInterval(poller);
  poller = setInterval(async () => {
    let scan;
    try {
      const res = await fetch(`${API_BASE}/scans/${id}`);
      if (!res.ok) throw new Error(res.status);
      scan = await res.json();
    } catch (err) {
      clearInterval(poller); poller = null;
      await loadScans();
      return;
    }
    if (isDoneStatus(scan.status)) {
      if (doneMs[id] == null) doneMs[id] = Date.now() - new Date(scan.createdAt).getTime();
      clearInterval(poller); poller = null;
    }
    await loadScans();
  }, 1500);
}
function isDoneStatus(status) {
  return ['PASSED', 'BLOCKED', 'CANCELLED', 'ERROR', 'COMPLETED', 'FAILURE', 'SUCCESS'].includes((status || '').toUpperCase());
}

/* ---------- run form ---------- */
let currentGate = 'gate2';
function selectedGate() { return currentGate; }
function applyGateSelection() {
  const g2 = currentGate === 'gate2';
  document.querySelectorAll('.g1-field').forEach((el) => { el.hidden = g2; });
  document.querySelectorAll('.gate-opt').forEach((b) => b.classList.toggle('active', b.dataset.gate === currentGate));
  $('gate-desc').textContent = g2
    ? 'Gate 2 — AI security review: injection check → AI review → Semgrep proof → verdict'
    : 'Gate 1 — CI checks: tests, Semgrep, Gitleaks, osv-scanner, Trivy, SBOM (via GitHub Actions or local tools)';
  renderTools();
}
document.querySelectorAll('.gate-opt').forEach((btn) => btn.addEventListener('click', () => {
  currentGate = btn.dataset.gate;
  applyGateSelection();
}));
applyGateSelection();

/* ---------- GitHub repo / branch pickers (custom scrollable combobox) ---------- */
let repoItems = [];       // [{ value: cloneUrl, label: owner/repo }]
let branchItems = [];     // [{ value: name, label: name }]

/**
 * Turns a text input into a combobox with a small, scrollable dropdown panel.
 * getItems() returns [{value,label}]. Focus shows the full list; typing filters it.
 */
function attachCombobox(inputId, getItems) {
  const input = $(inputId);
  if (!input || !input.parentElement) return;
  const wrap = input.parentElement;
  wrap.classList.add('combo-wrap');
  const panel = document.createElement('div');
  panel.className = 'combo-panel';
  panel.hidden = true;
  wrap.appendChild(panel);
  let activeIdx = -1;

  function visibleItems(showAll) {
    const items = getItems() || [];
    const q = input.value.trim().toLowerCase();
    if (showAll || !q) return items;
    return items.filter((it) => (it.label + ' ' + it.value).toLowerCase().includes(q));
  }
  function select(it) {
    input.value = it.value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    hide();
  }
  function render(showAll) {
    const items = visibleItems(showAll);
    panel.replaceChildren();
    if (!items.length) { panel.hidden = true; return; }
    items.forEach((it, i) => {
      const opt = document.createElement('div');
      opt.className = 'combo-opt' + (i === activeIdx ? ' active' : '');
      const main = document.createElement('span');
      main.textContent = it.label;
      opt.appendChild(main);
      if (it.label !== it.value) {
        const sub = document.createElement('span');
        sub.className = 'combo-sub';
        sub.textContent = it.value;
        opt.appendChild(sub);
      }
      opt.addEventListener('mousedown', (e) => { e.preventDefault(); select(it); });
      panel.appendChild(opt);
    });
    panel.hidden = false;
  }
  function hide() { panel.hidden = true; activeIdx = -1; }
  function scrollActive() {
    const el = panel.querySelector('.combo-opt.active');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  input.addEventListener('focus', () => { activeIdx = -1; render(true); });
  input.addEventListener('input', () => { activeIdx = -1; render(false); });
  input.addEventListener('blur', () => setTimeout(hide, 120));
  input.addEventListener('keydown', (e) => {
    if (panel.hidden) { if (e.key === 'ArrowDown') { render(true); } return; }
    const items = visibleItems(false);
    if (e.key === 'ArrowDown') { e.preventDefault(); activeIdx = Math.min(activeIdx + 1, items.length - 1); render(false); scrollActive(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); activeIdx = Math.max(activeIdx - 1, 0); render(false); scrollActive(); }
    else if (e.key === 'Enter' && activeIdx >= 0 && items[activeIdx]) { e.preventDefault(); select(items[activeIdx]); }
    else if (e.key === 'Escape') { hide(); }
  });
  input._comboRefresh = () => { if (!panel.hidden) render(input.value.trim() === ''); };
}

async function loadRepoOptions() {
  try {
    const res = await fetch(`${API_BASE}/github/repos`);
    if (!res.ok) return;
    const repos = await res.json();
    if (!Array.isArray(repos) || !repos.length) return;
    // value = clone URL (what a scan needs); label = owner/repo for readability
    repoItems = repos.map((r) => ({ value: r.url, label: r.fullName || r.url }));
    if ($('repo-input')._comboRefresh) $('repo-input')._comboRefresh();
  } catch (_) { /* offline / no token: free-text entry still works */ }
}

let branchReqSeq = 0;
let lastBranchRepo = '';
async function loadBranchOptions(repoUrl) {
  const url = (repoUrl || '').trim();
  if (!url || url === lastBranchRepo) return;
  lastBranchRepo = url;
  const seq = ++branchReqSeq;
  branchItems = [];
  try {
    const res = await fetch(`${API_BASE}/github/branches?repoUrl=${encodeURIComponent(url)}`);
    if (!res.ok || seq !== branchReqSeq) return;
    const branches = await res.json();
    if (seq !== branchReqSeq || !Array.isArray(branches)) return;
    branchItems = branches.map((b) => ({ value: b, label: b }));
    if ($('branch-input')._comboRefresh) $('branch-input')._comboRefresh();
    if ($('baseBranch')._comboRefresh) $('baseBranch')._comboRefresh();
  } catch (_) { /* free-text entry still works */ }
}

attachCombobox('repo-input', () => repoItems);
attachCombobox('branch-input', () => branchItems);
attachCombobox('baseBranch', () => branchItems);

let branchDebounce;
$('repo-input').addEventListener('input', () => {
  clearTimeout(branchDebounce);
  const v = $('repo-input').value.trim();
  branchDebounce = setTimeout(() => loadBranchOptions(v), 400);
});
$('repo-input').addEventListener('change', () => loadBranchOptions($('repo-input').value.trim()));
loadRepoOptions();

function repoInput() { return $('repo-input').value.trim(); }
function branchInput() { return $('branch-input').value.trim(); }
function toCloneUrl(v) {
  if (!v) return '';
  if (v.includes('://') || v.startsWith('git@')) return v;
  return 'https://github.com/' + v.replace(/\.git$/, '') + '.git';
}

$('reset-btn').addEventListener('click', () => {
  $('branch-input').value = 'main';
  $('baseBranch').value = 'main';
  $('repo-input').value = '';
  lastBranchRepo = '';
  currentGate = 'gate2';
  applyGateSelection();
  setRunMessage('');
});

$('run-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const repo = repoInput();
  if (!repo) {
    setRunMessage('Enter a repository URL before starting a scan.', 'error');
    $('repo-input').focus();
    return;
  }
  setRunBusy(true);
  setRunMessage(`Starting ${selectedGate() === 'gate1' ? 'Gate 1 checks' : 'Gate 2 security review'}…`);
  try {
    if (selectedGate() === 'gate2') {
      const payload = {
        repoUrl: toCloneUrl(repo),
        branch: branchInput() || 'main',
        baseBranch: $('baseBranch').value || 'main',
      };
      const res = await fetch(`${API_BASE}/scans`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setRunMessage(`The scan service rejected the request (${res.status} ${res.statusText}).`, 'error');
        return;
      }
      const scan = await res.json();
      gate1Run = null;
      selectedScanId = scan.id;
      await loadScans();
      pollScan(scan.id);
      setRunMessage('Scan started. Results will update automatically.', 'success');
    } else {
      const payload = { mode: $('gate1-mode').value, repo: repoInput() || undefined, ref: branchInput() || undefined };
      const res = await fetch(`${API_BASE}/gate1`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!res.ok) {
        setRunMessage(`The scan service rejected the request (${res.status} ${res.statusText}).`, 'error');
        return;
      }
      const run = await res.json();
      const started = Date.now();
      gate1Run = normGate1(run);
      await loadScans();
      setRunMessage('Gate 1 checks started. Results will update automatically.', 'success');
      if (gate1Poller) clearInterval(gate1Poller);
      gate1Poller = setInterval(async () => {
        let r;
        try {
          const resp = await fetch(`${API_BASE}/gate1/${run.id}`);
          if (!resp.ok) throw new Error(resp.status);
          r = await resp.json();
        } catch (err) {
          clearInterval(gate1Poller); gate1Poller = null;
          return;
        }
        gate1Run = normGate1(r);
        if (isDoneStatus(r.status)) {
          gate1Run.durationMs = Date.now() - started;
          clearInterval(gate1Poller); gate1Poller = null;
        }
        await loadScans();
      }, 2000);
    }
  } catch (err) {
    setRunMessage(`Cannot reach the scan service at ${API_BASE}. Start scanner-service on port 8080, then try again.`, 'error');
  } finally {
    setRunBusy(false);
  }
});

$('stop-scan-btn').addEventListener('click', async () => {
  if (!selectedScanId) return;
  await fetch(`${API_BASE}/scans/${selectedScanId}/cancel`, { method: 'POST' });
  await loadScans();
});

$('view-all-runs').addEventListener('click', () => {
  showAllRuns = !showAllRuns;
  renderRuns();
});

$('clear-runs').addEventListener('click', async () => {
  if (!scans.length) {
    setRunMessage('There are no saved scans to clear.');
    return;
  }
  try {
    const res = await fetch(`${API_BASE}/scans`, { method: 'DELETE' });
    if (!res.ok) throw new Error(String(res.status));
    scans = [];
    selectedScanId = null;
    selectedFindingIdx = 0;
    gate1Run = null;
    renderAll();
    setRunMessage('Saved scan history cleared.', 'success');
  } catch (err) {
    setRunMessage(`Could not clear saved scans. Check that the scan service is running at ${API_BASE}.`, 'error');
  }
});

/* ---------- tabs ---------- */
document.querySelectorAll('#tabs .tab').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('#tabs .tab').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('.tab-panel').forEach((p) => { p.hidden = p.id !== 'tab-' + btn.dataset.tab; });
}));

/* ---------- downloads ---------- */
function downloadFile(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function buildJunitXml(run) {
  const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
  const suites = run.checks.map((c) => {
    const failed = ['FAIL', 'ERROR'].includes(c.status);
    const skipped = c.status === 'PENDING' ? 1 : 0;
    const failure = failed ? `\n        <failure message="${escAttr(c.details || c.status)}">${escAttr(c.details || '')}</failure>` : '';
    return `    <testsuite name="${escAttr(c.name)}" tests="1" failures="${failed ? 1 : 0}" errors="0" skipped="${skipped}">
      <testcase name="${escAttr(c.name)}" classname="security-pipeline">${failure}</testcase>
    </testsuite>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="Security Pipeline" tests="${run.checks.length}">
${suites}
</testsuites>`;
}
document.querySelectorAll('.dl-btn').forEach((btn) => btn.addEventListener('click', () => {
  const run = currentRun();
  if (!run) { alert('Select a run first — click a row under "Recent Test Runs".'); return; }
  const base = 'security-report-run-' + String(run.key).replace(/^(scan|gate1)-/, '');
  switch (btn.dataset.dl) {
    case 'html': downloadFile(base + '.html', buildReportHtml(run.raw), 'text/html'); break;
    case 'pdf': downloadReport(); break;
    case 'junit': downloadFile(base + '.xml', buildJunitXml(run), 'application/xml'); break;
    case 'json': downloadFile(base + '-findings.json', JSON.stringify(run.findings, null, 2), 'application/json'); break;
    case 'logs': {
      const lines = (run.rawLog && run.rawLog.length) ? run.rawLog
        : run.checks.map((c) => `${c.name}: ${c.status}${c.details ? ' - ' + c.details : ''}`);
      downloadFile(base + '.txt', lines.join('\n'), 'text/plain');
      break;
    }
  }
}));

/* ---------- PDF report ---------- */
const STEP_META = [
  ['Unit tests', 'Runtime / JUnit', 'Verifies the review environment and toolchain are ready'],
  ['Integration tests', 'Git', 'Clones the repository and loads the PR diff (base → branch)'],
  ['ripgrep', 'ripgrep', 'Fast regex sweep for security hotspots: hardcoded secrets, command exec, unsafe deserialization, disabled TLS, weak crypto'],
  ['tree-sitter', 'tree-sitter CLI', 'Parses the changed source files into ASTs for a structural summary'],
  ['Red Team', 'RedTeamService (HTTP + nuclei)', 'Live DAST probe of PUBLIC targets in .secgate/services.yaml: security headers, TLS, exposed sensitive paths, admin surface'],
  ['L1', 'LLM — integrity guard', 'Detects prompt-injection / instruction tampering in the diff (untrusted-content check)'],
  ['L2', 'LLM — AI review', 'Broken access control, IDOR, missing authz (OWASP A01)'],
  ['L3', 'LLM — AI review', 'Secrets, PII, sensitive logging, crypto failures (OWASP A02)'],
  ['L4', 'LLM — AI review', 'SQL/command injection, XSS, path traversal, deserialization (OWASP A03)'],
  ['L5', 'LLM — AI review', 'Vulnerable/outdated components & supply-chain risk (OWASP A06)'],
  ['L6', 'LLM — AI review', 'Insecure design & business-logic flaws, fail-open handling (OWASP A04)'],
  ['Semgrep proof', 'Semgrep + Docker sandbox', 'Verifies each AI finding with a generated Semgrep rule, then an optional network-disabled sandbox test — only proven findings block'],
  ['Final verdict', 'OPA policy / decision engine', 'Applies the block-vs-allow policy over the confirmed findings'],
  ['Semgrep (SAST)', 'Semgrep', 'Static analysis with the p/security-audit ruleset'],
  ['Gitleaks', 'Gitleaks', 'Scans the repo for committed secrets/credentials'],
  ['osv-scanner', 'osv-scanner', 'Checks dependencies against the OSV vulnerability database'],
  ['Trivy', 'Trivy', 'Filesystem vuln + IaC/container misconfig + secret scan'],
  ['Syft', 'Syft', 'Generates the CycloneDX software bill of materials (SBOM)'],
  ['actionlint', 'actionlint', 'Lints GitHub Actions workflow files'],
  ['zizmor', 'zizmor', 'Audits CI/CD workflows for security weaknesses'],
];
function stepMeta(name) {
  const hit = STEP_META.find(([k]) => name.includes(k));
  return hit ? { tool: hit[1], checks: hit[2] } : { tool: '—', checks: '—' };
}
function buildReportHtml(scan) {
  const checkMap = parseChecks(scan.log || []);
  const checks = Object.entries(checkMap);
  const isGate2 = checks.some(([n]) => /^L\d|Gate 2/.test(n)) || (scan.findings || []).some((f) => (f.layer || '').includes('Gate 2'));
  const gate = isGate2 ? 'Gate 2 — AI Security Review' : 'Security Gate';
  const findings = scan.findings || [];
  const pass = checks.filter(([, c]) => c.status === 'PASS').length;
  const fail = checks.filter(([, c]) => ['FAIL', 'ERROR'].includes(c.status)).length;
  const skip = checks.filter(([, c]) => !['PASS', 'FAIL', 'ERROR'].includes(c.status)).length;
  const pillClsR = (s) => s === 'PASS' ? 'ok' : (['FAIL', 'ERROR'].includes(s) ? 'bad' : 'skip');
  const sevCls = (s) => ['HIGH', 'CRITICAL'].includes((s || '').toUpperCase()) ? 'bad' : ((s || '').toUpperCase() === 'MEDIUM' ? 'warn' : 'skip');
  const title = `security-report-scan-${scan.id}`;

  const sevCount = (s) => findings.filter((f) => (f.severity || '').toUpperCase() === s).length;
  const crit = sevCount('CRITICAL'), high = sevCount('HIGH'), med = sevCount('MEDIUM'), low = sevCount('LOW');
  const confirmed = findings.filter((f) => (f.proofStatus || '').toUpperCase() === 'CONFIRMED').length;
  const blockers = findings.filter((f) => (f.proofStatus || '').toUpperCase() === 'CONFIRMED' && ['HIGH', 'CRITICAL'].includes((f.severity || '').toUpperCase()));
  const rationale = (scan.verdict === 'BLOCKED')
    ? `Blocked because ${blockers.length} confirmed HIGH/CRITICAL finding(s): ${blockers.map((f) => esc(f.title)).join('; ') || 'see findings'}.`
    : (scan.verdict === 'PASS' ? 'Passed — no confirmed HIGH/CRITICAL findings and no integrity failures.' : `Verdict: ${esc(scan.verdict || '—')}.`);

  const stepRows = checks.length ? checks.map(([name, c]) => {
    const m = stepMeta(name);
    return `<tr><td>${esc(name)}</td><td>${esc(m.tool)}</td><td>${esc(m.checks)}</td><td><span class="pill ${pillClsR(c.status)}">${esc(c.status)}</span></td><td>${esc(c.details || '')}</td></tr>`;
  }).join('') : '<tr><td colspan="5">No steps were recorded.</td></tr>';

  const findingCards = findings.length ? findings.map((f, i) => `
    <div class="finding">
      <h3><span class="pill ${sevCls(f.severity)}">${esc(f.severity || '—')}</span> ${i + 1}. ${esc(f.title || 'Finding')}</h3>
      <div class="meta">
        ${f.layer ? `<b>Source:</b> ${esc(f.layer)} &nbsp;·&nbsp; ` : ''}
        <b>Location:</b> ${esc(f.file || '—')}${f.line ? ':' + esc(f.line) : ''} &nbsp;·&nbsp;
        <b>${esc(f.cwe || 'CWE-?')}</b> ${esc(f.owasp || '')} &nbsp;·&nbsp;
        <b>Proof:</b> ${esc(f.proofStatus || '—')}
      </div>
      <p>${esc(f.description || 'No description.')}</p>
      <div class="ev"><b>Evidence</b><pre>${esc((f.proof || 'Proof pending.').trim())}</pre></div>
      <div class="fix"><b>Suggested fix:</b> ${esc(f.fix || 'Review the affected code path.')}</div>
    </div>`).join('') : '<p>No findings were reported for this run.</p>';

  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
  <style>
    * { box-sizing: border-box; }
    body { font: 13px/1.5 -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #1a1a2e; margin: 32px; }
    h1 { font-size: 22px; margin: 0 0 4px; }
    h2 { font-size: 15px; margin: 24px 0 8px; border-bottom: 2px solid #e5e7eb; padding-bottom: 4px; }
    h3 { font-size: 13px; margin: 0 0 6px; }
    .sub { color: #6b7280; margin: 0 0 16px; }
    table { border-collapse: collapse; width: 100%; font-size: 12px; }
    th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #f3f4f6; }
    .grid { display: grid; grid-template-columns: 140px 1fr; gap: 2px 12px; font-size: 12.5px; margin-bottom: 8px; }
    .grid b { color: #374151; }
    .pill { display: inline-block; padding: 1px 8px; border-radius: 10px; font-size: 11px; font-weight: 600; color: #fff; }
    .pill.ok { background: #16a34a; } .pill.bad { background: #dc2626; } .pill.warn { background: #d97706; } .pill.skip { background: #9ca3af; }
    .finding { border: 1px solid #e5e7eb; border-radius: 8px; padding: 10px 12px; margin: 10px 0; page-break-inside: avoid; }
    .finding .meta { color: #6b7280; font-size: 11.5px; margin-bottom: 6px; }
    .ev pre { background: #0b1020; color: #d6e2ff; padding: 8px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 11px; overflow: hidden; }
    .fix { background: #ecfdf5; border-left: 3px solid #16a34a; padding: 6px 8px; border-radius: 4px; }
    pre.log { background: #0b1020; color: #d6e2ff; padding: 10px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 11px; }
    @media print { body { margin: 12mm; } h2 { page-break-after: avoid; } }
  </style></head><body>
    <h1>Security Pipeline Report</h1>
    <p class="sub">${esc(gate)} · Scan #${esc(scan.id)} · Verdict <b>${esc(scan.verdict || '—')}</b></p>
    <div class="grid">
      <b>Repository</b><span>${esc(scan.repoUrl || '—')}</span>
      <b>Branch</b><span>${esc(scan.branch || '—')}</span>
      <b>Started</b><span>${esc(scan.createdAt || '—')}</span>
      <b>Status</b><span>${esc(scan.status || '—')}</span>
      <b>Verdict</b><span>${esc(scan.verdict || '—')}</span>
      <b>Summary</b><span>${esc(scan.summary || '—')}</span>
      <b>Generated</b><span>${esc(new Date().toISOString())}</span>
    </div>

    <h2>Result summary</h2>
    <div class="grid">
      <b>Verdict</b><span><span class="pill ${scan.verdict === 'BLOCKED' ? 'bad' : (scan.verdict === 'PASS' ? 'ok' : 'skip')}">${esc(scan.verdict || '—')}</span></span>
      <b>Why</b><span>${rationale}</span>
      <b>Findings</b><span>${findings.length} total · ${confirmed} confirmed</span>
      <b>By severity</b><span><span class="pill bad">${crit} critical</span> <span class="pill bad">${high} high</span> <span class="pill warn">${med} medium</span> <span class="pill skip">${low} low</span></span>
      <b>Steps</b><span><span class="pill ok">${pass} passed</span> <span class="pill bad">${fail} failed</span> <span class="pill skip">${skip} skipped/not-run</span></span>
    </div>

    <h2>Steps performed (${checks.length}) — which tool ran which test</h2>
    <table><thead><tr><th>Step</th><th>Tool</th><th>What it checks</th><th>Result</th><th>Details</th></tr></thead><tbody>${stepRows}</tbody></table>

    <h2>Findings (${findings.length})</h2>
    ${findingCards}

    <h2>Full execution log</h2>
    <pre class="log">${esc((scan.log || []).join('\n'))}</pre>
  </body></html>`;
}
function downloadReport() {
  const run = currentRun();
  if (!run) { alert('Select a run first — click a row under "Recent Test Runs".'); return; }
  const html = buildReportHtml(run.raw);
  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  doc.open(); doc.write(html); doc.close();
  const go = () => {
    try { iframe.contentWindow.focus(); iframe.contentWindow.print(); }
    catch (e) { alert('Could not open the print dialog: ' + e); }
    setTimeout(() => iframe.remove(), 2000);
  };
  if (iframe.contentWindow.document.readyState === 'complete') setTimeout(go, 50);
  else iframe.onload = () => setTimeout(go, 50);
}

/* ---------- scan detail dialog ---------- */
function reportSourceFor(run) {
  if (run.key.startsWith('scan-')) return run.raw;
  return {
    id: run.raw.id,
    repoUrl: run.raw.repo || '—',
    branch: run.raw.ref || '—',
    createdAt: run.createdAt,
    status: run.status,
    verdict: run.verdict,
    summary: run.raw.summary || 'Gate 1 run',
    findings: run.findings,
    log: run.checks.map((c) => `${c.name}: ${c.status}${c.details ? ' - ' + c.details : ''}`),
  };
}
function openScanModal(id) {
  const scan = scans.find((item) => item.id === id);
  if (!scan) return;
  $('modal-title').textContent = `Scan report #${scan.id}`;
  $('modal-frame').srcdoc = buildReportHtml(reportSourceFor(normScan(scan)));
  $('scan-modal').hidden = false;
}
function closeScanModal() {
  $('scan-modal').hidden = true;
  $('modal-frame').srcdoc = '';
}
$('modal-close').addEventListener('click', closeScanModal);
$('scan-modal').addEventListener('click', (event) => {
  if (event.target === $('scan-modal')) closeScanModal();
});
$('modal-print').addEventListener('click', () => {
  const frame = $('modal-frame');
  if (frame.contentWindow) frame.contentWindow.print();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('scan-modal').hidden) closeScanModal();
});

/* ---------- theme ---------- */
$('theme-toggle').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? '' : 'dark';
  document.documentElement.setAttribute('data-theme', cur);
  localStorage.setItem('theme', cur);
});
if (localStorage.getItem('theme') === 'dark') document.documentElement.setAttribute('data-theme', 'dark');

loadScans();
