const API = (() => {
  async function request(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const token = localStorage.getItem('token');
    if (token) headers['Authorization'] = 'Bearer ' + token;
    const res = await fetch('/api' + path, { headers, ...opts });
    const data = await res.json();
    if (!res.ok && !data.error) data.error = 'Request failed (' + res.status + ')';
    return data;
  }
  return {
    register: (b) => request('/auth/register', { method: 'POST', body: JSON.stringify(b) }),
    login: (b) => request('/auth/login', { method: 'POST', body: JSON.stringify(b) }),
    me: () => request('/auth/me'),
    users: () => request('/users'),
    getUser: (id) => request('/users/' + id),
    createSession: (b) => request('/sessions', { method: 'POST', body: JSON.stringify(b) }),
    getSessions: (q) => request('/sessions' + (q ? '?' + new URLSearchParams(q) : '')),
    getSession: (id) => request('/sessions/' + id),
    confirmSession: (id, uid) => request('/sessions/' + id + '/confirm', { method: 'POST', body: JSON.stringify({ user_id: uid }) }),
    transcript: (id) => request('/transcript/' + id),
    exportTranscript: (id) => request('/transcript/' + id + '/export'),
    verifySession: (id) => request('/verify/session/' + id),
    verifyChain: (m, c) => request('/verify/chain/' + m + '/' + c),
    health: () => request('/health')
  };
})();

const App = {
  user: null,
  sessions: [],
  users: [],
  currentView: 'dashboard',
  currentTab: 'all',

  async init() {
    await this.loadUsers();
    const token = localStorage.getItem('token');
    if (token) {
      const data = await API.me();
      if (!data.error) {
        this.user = data;
        this.renderNav();
        this.showView('dashboard');
        await this.loadDashboard();
        return;
      }
      localStorage.removeItem('token');
    }
    this.showView('login');
  },

  toast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(100%)'; el.style.transition = 'all 0.3s'; setTimeout(() => el.remove(), 300); }, 3500);
  },

  async loadUsers() {
    const data = await API.users();
    if (!data.error) this.users = data;
  },

  renderNav() {
    const links = document.getElementById('navLinks');
    if (this.user) {
      const roleBadge = this.user.role === 'mentor' ? 'Mentor' : 'Mentee';
      links.innerHTML = `
        <button class="nav-link active" data-view="dashboard">Dashboard</button>
        <button class="nav-link" data-view="sessions">Sessions</button>
        <button class="nav-link" data-view="transcript">Transcript</button>
        <button class="nav-link" data-view="verify">Verify</button>
        <div class="nav-user">
          <span>${this.user.display_name}</span>
          <span class="badge ${this.user.role === 'mentor' ? 'badge-mentor' : 'badge-mentee'}">${roleBadge}</span>
          <button class="btn btn-ghost btn-xs" onclick="App.logout()">Logout</button>
        </div>
      `;
    } else {
      links.innerHTML = `
        <button class="nav-link active" data-view="login">Sign In</button>
        <button class="nav-link" data-view="register">Register</button>
      `;
    }
    document.querySelectorAll('.nav-link[data-view]').forEach(el => {
      el.addEventListener('click', () => this.showView(el.dataset.view));
    });
  },

  async showView(view) {
    this.currentView = view;
    document.querySelectorAll('.page').forEach(p => p.classList.add('hidden'));
    const page = document.getElementById('page-' + view);
    if (page) page.classList.remove('hidden');
    document.querySelectorAll('.nav-link').forEach(l => l.classList.remove('active'));
    const activeLink = document.querySelector('.nav-link[data-view="' + view + '"]');
    if (activeLink) activeLink.classList.add('active');
    if (view === 'dashboard' && this.user) await this.loadDashboard();
    if (view === 'sessions') { this.currentTab = 'all'; await this.loadSessions(); }
    if (view === 'transcript' && this.user) await this.loadTranscript();
  },

  async login() {
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    if (!username || !password) return this.toast('Enter username and password', 'error');
    const data = await API.login({ username, password });
    if (data.error) return this.toast(data.error, 'error');
    localStorage.setItem('token', data.token);
    this.user = data.user;
    this.sessions = data.sessions || [];
    this.renderNav();
    await this.loadUsers();
    this.showView('dashboard');
    this.toast('Welcome back, ' + data.user.display_name, 'success');
  },

  async register() {
    const username = document.getElementById('regUsername').value.trim();
    const display_name = document.getElementById('regDisplayName').value.trim();
    const role = document.getElementById('regRole').value;
    const password = document.getElementById('regPassword').value;
    if (!username || !display_name || !password) return this.toast('All fields required', 'error');
    if (password.length < 4) return this.toast('Password must be 4+ characters', 'error');
    const data = await API.register({ username, display_name, password, role });
    if (data.error) return this.toast(data.error, 'error');
    localStorage.setItem('token', data.token);
    this.user = data.user;
    this.renderNav();
    await this.loadUsers();
    this.showView('dashboard');
    this.toast('Account created! Welcome, ' + data.user.display_name, 'success');
  },

  logout() {
    localStorage.removeItem('token');
    this.user = null;
    this.sessions = [];
    this.renderNav();
    this.showView('login');
    this.toast('Logged out', 'info');
  },

  async loadDashboard() {
    const data = await API.login({ username: this.user.username, password: '__session__' });
    if (!data.error && data.sessions) this.sessions = data.sessions;
    document.getElementById('dashGreeting').textContent = 'Good ' + (new Date().getHours() < 12 ? 'morning' : 'afternoon') + ', ' + this.user.display_name;
    const sessions = this.sessions;
    const confirmed = sessions.filter(s => s.mentor_confirmed && s.mentee_confirmed);
    const pending = sessions.filter(s => !(s.mentor_confirmed && s.mentee_confirmed));
    const totalHours = sessions.reduce((sum, s) => sum + s.duration_minutes, 0) / 60;
    const pendingCount = this.user.role === 'mentor'
      ? sessions.filter(s => !s.mentee_confirmed).length
      : sessions.filter(s => !s.mentor_confirmed).length;

    document.getElementById('statSessions').textContent = confirmed.length;
    document.getElementById('statHours').textContent = totalHours.toFixed(1);
    document.getElementById('statPending').textContent = pendingCount;
    document.getElementById('statTotal').textContent = sessions.length;

    const recent = sessions.slice(0, 5);
    const tbody = document.getElementById('recentSessions');
    if (!recent.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-state"><p>No sessions yet. ' + (this.user.role === 'mentor' ? 'Log your first session!' : 'Ask your mentor to log a session.') + '</p></td></tr>';
    } else {
      tbody.innerHTML = recent.map(s => {
        const confirmed = s.mentor_confirmed && s.mentee_confirmed;
        return `<tr>
          <td>${s.session_date}</td>
          <td><strong>${this.esc(s.topic)}</strong></td>
          <td><span class="badge badge-mentor">${this.esc(s.mentor_name)}</span></td>
          <td><span class="badge badge-mentee">${this.esc(s.mentee_name)}</span></td>
          <td>${s.duration_minutes}m</td>
          <td>${confirmed ? '<span class="badge badge-confirmed">Confirmed</span>' : '<span class="badge badge-pending">Pending</span>'}</td>
        </tr>`;
      }).join('');
    }

    document.getElementById('pendingAlert').classList.toggle('hidden', pendingCount === 0);
    document.getElementById('pendingCount').textContent = pendingCount;
  },

  async loadSessions() {
    const container = document.getElementById('sessionsContainer');
    container.innerHTML = '<div class="loading-overlay"><div class="spinner"></div></div>';
    const status = this.currentTab === 'all' ? '' : this.currentTab;
    const params = {};
    if (status) params.status = status;
    if (this.user) {
      params.mentor = this.user.id;
      params.mentee = this.user.id;
    }
    const data = await API.getSessions(params);
    if (data.error) { container.innerHTML = '<div class="empty-state"><p>' + data.error + '</p></div>'; return; }
    this.sessions = data;
    this.renderSessionsTable(container, data);
  },

  renderSessionsTable(container, sessions) {
    if (!sessions || !sessions.length) {
      container.innerHTML = '<div class="empty-state"><p>No sessions found</p></div>';
      return;
    }
    let html = '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Topic</th><th>Mentor</th><th>Mentee</th><th>Duration</th><th>Status</th><th></th></tr></thead><tbody>';
    for (const s of sessions) {
      const confirmed = s.mentor_confirmed && s.mentee_confirmed;
      const canConfirm = this.user && (
        (this.user.role === 'mentor' && !s.mentor_confirmed && s.mentor_id === this.user.id) ||
        (this.user.role === 'mentee' && !s.mentee_confirmed && s.mentee_id === this.user.id)
      );
      html += `<tr>
        <td>${s.session_date}</td>
        <td><strong>${this.esc(s.topic)}</strong>${s.notes ? '<br><span class="text-xs text-muted">' + this.esc(s.notes.substring(0, 60)) + '</span>' : ''}</td>
        <td><span class="badge badge-mentor">${this.esc(s.mentor_name)}</span></td>
        <td><span class="badge badge-mentee">${this.esc(s.mentee_name)}</span></td>
        <td>${s.duration_minutes}m</td>
        <td>${confirmed ? '<span class="badge badge-confirmed">Confirmed</span>' : '<span class="badge badge-pending">Pending</span>'}</td>
        <td>${canConfirm ? '<button class="btn btn-success btn-xs" onclick="App.confirmSession(' + s.id + ')">Confirm</button>' :
          confirmed ? '<span class="text-xs text-muted">✓ Both confirmed</span>' : '<span class="text-xs text-muted">Waiting</span>'}</td>
      </tr>`;
    }
    html += '</tbody></table></div>';
    container.innerHTML = html;
  },

  switchTab(tab, el) {
    this.currentTab = tab;
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    el.classList.add('active');
    this.loadSessions();
  },

  async confirmSession(id) {
    const data = await API.confirmSession(id, this.user.id);
    if (data.error) return this.toast(data.error, 'error');
    this.toast('Session confirmed!', 'success');
    await this.loadSessions();
    await this.loadDashboard();
  },

  searchSessions() {
    const q = document.getElementById('sessionSearch').value.trim();
    const container = document.getElementById('sessionsContainer');
    const filtered = this.sessions.filter(s =>
      !q || s.topic.toLowerCase().includes(q.toLowerCase()) ||
      s.notes.toLowerCase().includes(q.toLowerCase()) ||
      s.mentor_name.toLowerCase().includes(q.toLowerCase()) ||
      s.mentee_name.toLowerCase().includes(q.toLowerCase())
    );
    this.renderSessionsTable(container, filtered);
  },

  showNewSessionModal() {
    if (!this.user || this.user.role !== 'mentor') return;
    document.getElementById('sessionModal').classList.remove('hidden');
    document.getElementById('sessionTopic').value = '';
    document.getElementById('sessionDuration').value = '';
    document.getElementById('sessionNotes').value = '';
    document.getElementById('sessionDate').value = new Date().toISOString().split('T')[0];
    const sel = document.getElementById('sessionMenteeId');
    sel.innerHTML = '<option value="">Select mentee...</option>';
    this.users.filter(u => u.role === 'mentee').forEach(m => {
      sel.innerHTML += '<option value="' + m.id + '">' + this.esc(m.display_name) + ' (@' + this.esc(m.username) + ')</option>';
    });
  },

  closeModal(id) {
    document.getElementById(id).classList.add('hidden');
  },

  async createSession() {
    const mentee_id = parseInt(document.getElementById('sessionMenteeId').value);
    const topic = document.getElementById('sessionTopic').value.trim();
    const duration_minutes = parseInt(document.getElementById('sessionDuration').value);
    const session_date = document.getElementById('sessionDate').value;
    const notes = document.getElementById('sessionNotes').value.trim();
    if (!mentee_id) return this.toast('Select a mentee', 'error');
    if (!topic) return this.toast('Enter a topic', 'error');
    if (!duration_minutes || duration_minutes < 1) return this.toast('Enter valid duration', 'error');
    if (!session_date) return this.toast('Select a date', 'error');
    const data = await API.createSession({ mentee_id, topic, duration_minutes, notes, session_date });
    if (data.error) return this.toast(data.error, 'error');
    this.closeModal('sessionModal');
    this.toast('Session logged and cryptographically signed!', 'success');
    await this.loadDashboard();
  },

  async loadTranscript() {
    if (!this.user) return;
    const container = document.getElementById('transcriptContainer');
    container.innerHTML = '<div class="loading-overlay"><div class="spinner"></div></div>';
    const data = await API.transcript(this.user.id);
    if (data.error) { container.innerHTML = '<div class="empty-state"><p>' + data.error + '</p></div>'; return; }
    if (!data.sessions || !data.sessions.length) {
      container.innerHTML = '<div class="empty-state"><p>No confirmed sessions yet.</p><p class="text-sm text-muted">Sessions appear here once both parties have confirmed them.</p></div>';
      return;
    }
    let html = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
      <div><strong>${data.total_sessions} sessions</strong> &middot; ${data.total_hours} total hours</div>
      <button class="btn btn-outline btn-sm" onclick="App.exportTranscript()">Export JSON</button>
    </div>`;
    html += '<div class="table-wrap"><table><thead><tr><th>#</th><th>Date</th><th>Topic</th><th>Mentor</th><th>Mentee</th><th>Duration</th><th>Chain Hash</th></tr></thead><tbody>';
    data.sessions.forEach((s, i) => {
      html += `<tr>
        <td>${i + 1}</td>
        <td>${s.session_date}</td>
        <td><strong>${this.esc(s.topic)}</strong></td>
        <td><span class="badge badge-mentor">${this.esc(s.mentor)}</span></td>
        <td><span class="badge badge-mentee">${this.esc(s.mentee)}</span></td>
        <td>${s.duration_minutes}m</td>
        <td><span class="hash">${s.chain_hash.substring(0, 14)}...</span></td>
      </tr>`;
    });
    html += '</tbody></table></div>';
    const chainOk = data.sessions.every((s, i) => !s.previous_hash || i === 0 || s.previous_hash === data.sessions[i - 1].chain_hash);
    html += `<div class="card mt-3" style="padding:16px;background:var(--bg)">
      <div class="flex gap-3">
        <span class="text-sm"><strong>Chain integrity:</strong> <span class="${chainOk ? 'text-green' : 'text-red'}">${chainOk ? 'Intact' : 'Broken'}</span></span>
        <span class="text-sm"><strong>Period:</strong> ${data.sessions[0].session_date} &mdash; ${data.sessions[data.sessions.length - 1].session_date}</span>
      </div>
    </div>`;
    container.innerHTML = html;
  },

  async exportTranscript() {
    const data = await API.exportTranscript(this.user.id);
    if (data.error) return this.toast(data.error, 'error');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'transcript-' + this.user.username + '-' + new Date().toISOString().split('T')[0] + '.json';
    a.click();
    URL.revokeObjectURL(a.href);
    this.toast('Transcript exported', 'success');
  },

  async verifySession() {
    const id = document.getElementById('verifySessionId').value;
    if (!id) return this.toast('Enter a session ID', 'error');
    const container = document.getElementById('verifySessionResult');
    container.innerHTML = '<div class="loading-overlay"><div class="spinner"></div></div>';
    container.classList.remove('hidden');
    const data = await API.verifySession(id);
    if (data.error) { container.innerHTML = '<div class="card"><p class="text-red">' + data.error + '</p></div>'; return; }
    const c = data.checks;
    const ok = c.passed;
    container.innerHTML = `<div class="card">
      <div class="flex-between">
        <div>
          <h3 style="margin-bottom:4px">Session #${data.session.id}: ${this.esc(data.session.topic)}</h3>
          <p class="text-sm text-muted">${this.esc(data.session.mentor)} (mentor) &rarr; ${this.esc(data.session.mentee)} (mentee) &middot; ${data.session.date}</p>
        </div>
        <span class="badge ${ok ? 'badge-verified' : 'badge-tampered'}">${ok ? 'VERIFIED' : 'TAMPERED'}</span>
      </div>
      <div class="mt-3" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <div class="card" style="padding:12px;background:var(--bg)"><span class="text-xs text-muted">Hash Integrity</span><br><span class="${c.hash_integrity ? 'text-green' : 'text-red'}" style="font-weight:600">${c.hash_integrity ? 'PASS' : 'FAIL'}</span></div>
        <div class="card" style="padding:12px;background:var(--bg)"><span class="text-xs text-muted">Mentor Signature</span><br><span class="${c.mentor_signature ? 'text-green' : 'text-red'}" style="font-weight:600">${c.mentor_signature ? 'VALID' : 'INVALID'}</span></div>
        <div class="card" style="padding:12px;background:var(--bg)"><span class="text-xs text-muted">Mentee Signature</span><br><span class="${c.mentee_signature ? 'text-green' : c.mentee_signature === false ? 'text-red' : 'text-muted'}" style="font-weight:600">${c.mentee_signature ? 'VALID' : c.mentee_signature === false ? 'INVALID' : 'N/A'}</span></div>
        <div class="card" style="padding:12px;background:var(--bg)"><span class="text-xs text-muted">Chain Link</span><br><span class="${c.chain_link ? 'text-green' : 'text-red'}" style="font-weight:600">${c.chain_link ? 'INTACT' : 'BROKEN'}</span></div>
      </div>
    </div>`;
  },

  async verifyChain() {
    const mentorId = document.getElementById('verifyMentorId').value;
    const menteeId = document.getElementById('verifyMenteeId').value;
    if (!mentorId || !menteeId) return this.toast('Enter both mentor and mentee IDs', 'error');
    const container = document.getElementById('verifyChainResult');
    container.innerHTML = '<div class="loading-overlay"><div class="spinner"></div></div>';
    container.classList.remove('hidden');
    const data = await API.verifyChain(mentorId, menteeId);
    if (data.error) { container.innerHTML = '<div class="card"><p class="text-red">' + data.error + '</p></div>'; return; }
    let html = `<div class="card">
      <div class="flex-between"><h3>Learning Chain</h3><span class="badge ${data.intact ? 'badge-verified' : 'badge-tampered'}">${data.intact ? 'INTACT' : 'COMPROMISED'} (${data.total} blocks)</span></div>
      <div class="chain-viz mt-3">`;
    data.blocks.forEach((b, i) => {
      const ok = b.hash_ok && b.link_ok;
      html += `<div class="chain-block ${ok ? 'ok' : 'fail'}">
        <span style="font-weight:600">${ok ? '\u2713' : '\u2717'}</span>
        Block #${b.id} &mdash; <span class="hash">${b.chain_hash ? b.chain_hash.substring(0, 18) + '...' : 'GENESIS'}</span>
        <div class="text-xs text-muted mt-2">Previous: ${b.previous_hash ? b.previous_hash.substring(0, 18) + '...' : 'none (genesis)'}</div>
      </div>`;
      if (i < data.blocks.length - 1) html += '<div class="chain-connector"></div>';
    });
    html += '</div></div>';
    container.innerHTML = html;
  },

  switchVerifyTab(tab) {
    document.querySelectorAll('#page-verify .verify-tab').forEach(t => t.classList.toggle('hidden', t.dataset.tab !== tab));
    document.querySelectorAll('#page-verify .tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
    document.getElementById('verifySessionResult').classList.add('hidden');
    document.getElementById('verifyChainResult').classList.add('hidden');
  },

  esc(str) {
    if (!str) return '';
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }
};

document.addEventListener('DOMContentLoaded', () => App.init());
