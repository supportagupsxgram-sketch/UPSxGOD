const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const axios = require('axios');
const { Server } = require('socket.io');
const { IgApiClient } = require('instagram-private-api');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET', 'POST', 'DELETE'] },
});

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA_DIR = process.env.UPSX_DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const FILES = {
  sessions: path.join(DATA_DIR, 'sessions.json'),
  groups: path.join(DATA_DIR, 'groups.json'),
  config: path.join(DATA_DIR, 'config.json'),
  logs: path.join(DATA_DIR, 'logs.json'),
};

function loadJson(filePath, fallback) {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : fallback;
  } catch (error) {
    console.warn(`[Storage] Could not read ${path.basename(filePath)}: ${error.message}`);
    return fallback;
  }
}

function saveJson(filePath, value) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

const defaultSessions = [
  { id: 1, username: 'aarav_rathore', status: 'Online', type: 'sessionid', value: 'mock_1', demo: true },
  { id: 2, username: 'rathore_07', status: 'Online', type: 'sessionid', value: 'mock_2', demo: true },
  { id: 3, username: 'upsx_king', status: 'Online', type: 'sessionid', value: 'mock_3', demo: true },
  { id: 4, username: 'dark_soulx', status: 'Online', type: 'sessionid', value: 'mock_4', demo: true },
  { id: 5, username: 'rathore.x', status: 'Error', type: 'credentials', value: '', demo: true },
  { id: 6, username: 'test_account', status: 'Offline', type: 'sessionid', value: 'mock_6', demo: true },
];

let sessions = loadJson(FILES.sessions, defaultSessions).map((session) => ({
  ...session,
  id: Number(session.id),
  type: session.type || session.login_type || 'sessionid',
  value: session.value || session.sessionid || '',
  demo: Boolean(session.demo || String(session.value || '').startsWith('mock_')),
}));

let groups = loadJson(FILES.groups, [
  { id: 'thread_101', name: 'Gaming Elite HQ', source: 'Auto', account: 'aarav_rathore' },
  { id: 'thread_102', name: 'Crypto & NFT Vips', source: 'Auto', account: 'aarav_rathore' },
  { id: 'thread_103', name: 'Instagram Growth Club', source: 'Manual', account: 'Admin' },
]);

let config = {
  messages: [
    '🔥 Hey everyone! Check out our new VIP community for exclusive growth tips!',
    '🚀 Boost your reach instantly! DM for details.',
    '💎 Active group! Drop your links and engage!',
    '⭐ Welcome new members! Let\'s grow together.',
  ],
  groupBaseName: 'UPSxGOD VIP Chat',
  delayMin: 10,
  delayMax: 13,
  roundPause: 300,
  renameFrequency: 3,
  ...loadJson(FILES.config, {}),
};

let logs = loadJson(FILES.logs, []);
const clients = new Map();
const EMOJIS = ['🔥', '🚀', '💎', '⭐', '⚡', '🌟', '🎯', '💫', '🏆', '👑'];
let botRunning = false;
let automationPromise = null;
let messageIndex = 0;
const stats = {
  roundCount: 0,
  totalSent: 0,
  successCount: 0,
  errorCount: 0,
  lastActivity: null,
};

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function safeSession(session) {
  return {
    id: session.id,
    username: session.username,
    status: session.status,
    type: session.type,
    lastLogin: session.lastLogin || null,
    error: session.error || null,
  };
}

function publicState() {
  return {
    botRunning,
    sessions: sessions.map(safeSession),
    groups,
    config,
    stats,
    logs: logs.slice(0, 100),
  };
}

function persistSessions() {
  saveJson(FILES.sessions, sessions.map(({ igClient, ...session }) => session));
}

function persistLogs() {
  saveJson(FILES.logs, logs.slice(0, 300));
}

function broadcastState() {
  io.emit('state_update', publicState());
}

function addLog(message, level = 'INFO') {
  const entry = {
    timestamp: new Date().toISOString(),
    message,
    level: String(level).toUpperCase(),
  };
  logs.unshift(entry);
  logs = logs.slice(0, 300);
  stats.lastActivity = entry.timestamp;
  console.log(`[${entry.timestamp}] [${entry.level}] ${entry.message}`);
  persistLogs();
  io.emit('log_message', entry);
  io.emit('stats_update', { stats, botRunning });
}

function normalizeThreadId(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (!raw.includes('instagram.com')) return raw;
  const parts = raw.split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

function getSession(id) {
  return sessions.find((session) => session.id === Number(id));
}

function setCookie(jar, cookie, url) {
  return new Promise((resolve, reject) => {
    jar.setCookie(cookie, url, (error) => (error ? reject(error) : resolve()));
  });
}

async function createInstagramClient(session) {
  const ig = new IgApiClient();
  ig.state.generateDevice(session.username);

  if (session.type === 'sessionid' && session.value && !session.demo) {
    await setCookie(
      ig.state.cookieJar,
      `sessionid=${session.value}; Domain=.instagram.com; Path=/`,
      'https://www.instagram.com',
    );
    const user = await ig.account.currentUser();
    return { ig, user };
  }

  if (session.type === 'credentials' && session.username && session.value && !session.demo) {
    await ig.simulate.preLoginFlow();
    const user = await ig.account.login(session.username, session.value);
    return { ig, user };
  }

  return null;
}

async function connectSession(session, announce = true) {
  if (session.demo) {
    session.status = session.status === 'Error' ? 'Error' : session.status || 'Online';
    if (announce) addLog(`${session.username} is ready in demo mode`, 'INFO');
    return true;
  }

  try {
    const result = await createInstagramClient(session);
    if (!result) throw new Error('Provide a valid session ID or password');
    clients.set(session.id, result.ig);
    session.status = 'Online';
    session.error = null;
    session.lastLogin = new Date().toISOString();
    if (result.user?.username) session.username = result.user.username;
    persistSessions();
    if (announce) addLog(`${session.username} logged in successfully`, 'SUCCESS');
    return true;
  } catch (error) {
    clients.delete(session.id);
    session.status = 'Error';
    session.error = error.message;
    persistSessions();
    addLog(`${session.username} login failed - ${error.message}`, 'ERROR');
    return false;
  }
}

async function hydratePersistedSessions() {
  for (const session of sessions) {
    if (!session.demo && session.value && session.status === 'Online') {
      await connectSession(session, false);
    }
  }
  broadcastState();
}

async function fetchGroupsForSession(session) {
  const client = clients.get(session.id);
  if (!client) {
    if (session.demo) {
      return groups.filter((group) => group.account === session.username || group.source === 'Manual');
    }
    throw new Error('Session is not authenticated');
  }

  const items = await client.feed.directInbox().items();
  return items
    .filter((thread) => thread.thread_id && (thread.thread_type === 'group' || thread.is_group || (thread.users || []).length > 1 || thread.thread_title))
    .map((thread) => ({
      id: String(thread.thread_id),
      name: thread.thread_title || `Instagram Group ${thread.thread_id}`,
      source: 'Auto',
      account: session.username,
    }));
}

async function renameGroup(group, newTitle, session) {
  const client = clients.get(session.id);
  if (client) {
    await client.entity.directThread(group.id).updateTitle(newTitle);
  }
  group.name = newTitle;
  group.updatedAt = new Date().toISOString();
  saveJson(FILES.groups, groups);
  addLog(`Renamed group ${group.id} to '${newTitle}'`, client ? 'SUCCESS' : 'INFO');
}

async function sendToGroup(session, group, message) {
  const client = clients.get(session.id);
  if (client) {
    await client.entity.directThread(group.id).broadcastText(message);
  } else if (!session.demo) {
    throw new Error('Session client is unavailable');
  }
}

function randomDelayMilliseconds() {
  const min = Math.max(0, Number(config.delayMin) || 10);
  const max = Math.max(min, Number(config.delayMax) || 13);
  return Math.floor(Math.random() * ((max - min) * 1000 + 1)) + min * 1000;
}

async function runAutomationLoop() {
  addLog('Bot automation loop started successfully.', 'INFO');
  try {
    while (botRunning) {
      stats.roundCount += 1;
      const currentRound = stats.roundCount;
      addLog(`--- Starting Message Round #${currentRound} ---`, 'INFO');

      const onlineSessions = sessions.filter((session) => session.status === 'Online');
      if (!onlineSessions.length) {
        addLog('No online sessions available. Retrying in 30 seconds...', 'ERROR');
        await sleep(30000);
        continue;
      }
      if (!groups.length) {
        addLog('No target groups available. Add groups before starting the bot.', 'ERROR');
        await sleep(30000);
        continue;
      }

      const messages = Array.isArray(config.messages) && config.messages.length ? config.messages : ['Hello from UPSxGOD!'];
      const shouldRename = currentRound % Math.max(1, Number(config.renameFrequency) || 3) === 0;
      const baseName = config.groupBaseName || 'UPSxGOD VIP Chat';

      for (const group of groups) {
        if (!botRunning) break;

        if (shouldRename) {
          const renameSession = onlineSessions.find((session) => clients.has(session.id)) || onlineSessions[0];
          const nextTitle = `${baseName} ${EMOJIS[Math.floor(Math.random() * EMOJIS.length)]}`;
          try {
            await renameGroup(group, nextTitle, renameSession);
          } catch (error) {
            stats.errorCount += 1;
            addLog(`Failed to rename ${group.id}: ${error.message}`, 'ERROR');
          }
        }

        for (const session of onlineSessions) {
          if (!botRunning) break;
          const message = messages[messageIndex % messages.length];
          messageIndex += 1;
          addLog(`Sending message to (${session.username}) -> @${group.name}`, 'SENT');
          try {
            await sendToGroup(session, group, message);
            stats.totalSent += 1;
            stats.successCount += 1;
            addLog(`Message sent successfully to (${session.username})`, 'SUCCESS');
          } catch (error) {
            stats.errorCount += 1;
            session.error = error.message;
            addLog(`Message failed for (${session.username}) -> @${group.name}: ${error.message}`, 'ERROR');
          }
          broadcastState();
          await sleep(randomDelayMilliseconds());
        }
      }

      if (!botRunning) break;
      addLog(`Round #${currentRound} completed. Pausing for ${Number(config.roundPause) || 300} seconds...`, 'INFO');
      const pauseUntil = Date.now() + Math.max(0, Number(config.roundPause) || 300) * 1000;
      while (botRunning && Date.now() < pauseUntil) await sleep(1000);
    }
  } finally {
    botRunning = false;
    automationPromise = null;
    addLog('Bot automation loop stopped.', 'INFO');
    broadcastState();
  }
}

function scheduleKeepAlive() {
  const renderUrl = process.env.RENDER_EXTERNAL_URL || process.env.PUBLIC_URL;
  if (!renderUrl) return;
  setInterval(async () => {
    try {
      await axios.get(`${renderUrl.replace(/\/$/, '')}/api/health`, { timeout: 15000 });
      console.log(`[KeepAlive] Self-pinged ${renderUrl}`);
    } catch (error) {
      console.warn(`[KeepAlive] Ping failed: ${error.message}`);
    }
  }, 10 * 60 * 1000);
}

io.on('connection', (socket) => {
  socket.emit('initial_state', publicState());
  socket.on('request_state', () => socket.emit('initial_state', publicState()));
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'UPSxGOD', timestamp: new Date().toISOString() }));
app.get('/api/status', (req, res) => res.json(publicState()));
app.get('/api/sessions', (req, res) => res.json(sessions.map(safeSession)));
app.get('/api/groups', (req, res) => res.json(groups));
app.get('/api/logs', (req, res) => res.json(logs));
app.get('/api/config', (req, res) => res.json(config));

app.post('/api/sessions', async (req, res) => {
  const { login_type: loginType = 'sessionid', username, sessionid, password } = req.body || {};
  if (!username) return res.status(400).json({ success: false, error: 'Username is required' });
  if (loginType === 'sessionid' && !sessionid) return res.status(400).json({ success: false, error: 'Session ID is required' });
  if (loginType === 'credentials' && !password) return res.status(400).json({ success: false, error: 'Password is required' });

  const id = sessions.length ? Math.max(...sessions.map((session) => session.id)) + 1 : 1;
  const session = {
    id,
    username: String(username).trim(),
    status: 'Offline',
    type: loginType,
    value: loginType === 'sessionid' ? String(sessionid).trim() : String(password),
    demo: false,
  };
  sessions.push(session);
  const connected = await connectSession(session);
  persistSessions();
  broadcastState();
  res.json({ success: true, session: safeSession(session), connected });
});

app.post('/api/sessions/:id', async (req, res) => {
  const session = getSession(req.params.id);
  const action = req.body?.action;
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });

  if (action === 'play') {
    const connected = await connectSession(session);
    session.status = connected ? 'Online' : 'Error';
  } else if (action === 'stop') {
    session.status = 'Offline';
    clients.delete(session.id);
    addLog(`${session.username} session stopped`, 'INFO');
  } else {
    return res.status(400).json({ success: false, error: 'Unknown session action' });
  }
  persistSessions();
  broadcastState();
  res.json({ success: true, session: safeSession(session) });
});

app.delete('/api/sessions/:id', (req, res) => {
  const id = Number(req.params.id);
  const session = getSession(id);
  if (!session) return res.status(404).json({ success: false, error: 'Session not found' });
  clients.delete(id);
  sessions = sessions.filter((item) => item.id !== id);
  persistSessions();
  addLog(`Session #${id} (${session.username}) deleted`, 'INFO');
  broadcastState();
  res.json({ success: true });
});

app.post('/api/groups', async (req, res) => {
  const { action = 'manual', thread_id: threadId, name, session_id: sessionId } = req.body || {};
  if (action === 'auto') {
    const session = getSession(sessionId) || sessions.find((item) => item.status === 'Online');
    if (!session) return res.status(400).json({ success: false, error: 'Add or start an online session first' });
    try {
      const fetched = await fetchGroupsForSession(session);
      let added = 0;
      for (const group of fetched) {
        if (!groups.some((existing) => existing.id === group.id)) {
          groups.push(group);
          added += 1;
        }
      }
      saveJson(FILES.groups, groups);
      addLog(`Auto-fetched ${fetched.length} groups from (${session.username}); ${added} new groups added`, 'SUCCESS');
      broadcastState();
      return res.json({ success: true, groups, fetched: fetched.length, added });
    } catch (error) {
      addLog(`Group fetch failed for (${session.username}): ${error.message}`, 'ERROR');
      return res.status(502).json({ success: false, error: error.message });
    }
  }

  const cleanedId = normalizeThreadId(threadId);
  if (!cleanedId) return res.status(400).json({ success: false, error: 'Thread ID or Instagram thread link is required' });
  if (!groups.some((group) => group.id === cleanedId)) {
    groups.push({ id: cleanedId, name: name || `Instagram Group ${cleanedId}`, source: 'Manual', account: 'Admin' });
    saveJson(FILES.groups, groups);
    addLog(`Manual group added: ${name || cleanedId} (${cleanedId})`, 'SUCCESS');
  }
  broadcastState();
  res.json({ success: true, groups });
});

app.delete('/api/groups/:id', (req, res) => {
  const groupId = String(req.params.id);
  groups = groups.filter((group) => group.id !== groupId);
  saveJson(FILES.groups, groups);
  addLog(`Group ${groupId} removed`, 'INFO');
  broadcastState();
  res.json({ success: true });
});

app.post('/api/config', (req, res) => {
  const body = req.body || {};
  config = {
    ...config,
    ...body,
    messages: Array.isArray(body.messages) ? body.messages.filter(Boolean) : config.messages,
    delayMin: Math.max(0, Number(body.delayMin ?? config.delayMin)),
    delayMax: Math.max(0, Number(body.delayMax ?? config.delayMax)),
    roundPause: Math.max(0, Number(body.roundPause ?? config.roundPause)),
    renameFrequency: Math.max(1, Number(body.renameFrequency ?? config.renameFrequency)),
  };
  saveJson(FILES.config, config);
  addLog('Panel configuration updated', 'SUCCESS');
  broadcastState();
  res.json({ success: true, config });
});

app.post('/api/bot/toggle', (req, res) => {
  const action = req.body?.action;
  if (action === 'start' && !botRunning) {
    botRunning = true;
    automationPromise = runAutomationLoop();
    addLog('BOT STARTED - Group auto-messaging is active', 'SUCCESS');
  } else if (action === 'stop' && botRunning) {
    botRunning = false;
    addLog('BOT STOP REQUESTED by user', 'INFO');
  }
  broadcastState();
  res.json({ success: true, bot_running: botRunning });
});

app.delete('/api/logs', (req, res) => {
  logs = [];
  persistLogs();
  io.emit('logs_cleared');
  broadcastState();
  res.json({ success: true });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

function startServer() {
  const parsedPort = Number(process.env.PORT);
  const PORT = Number.isFinite(parsedPort) ? parsedPort : 5000;
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`UPSxGOD Node.js server listening on port ${PORT}`);
    scheduleKeepAlive();
    void hydratePersistedSessions();
  });
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { app, server, startServer };
