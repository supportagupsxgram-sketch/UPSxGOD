import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import { IgApiClient } from 'instagram-private-api';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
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

// Clean initial state: zero seeded accounts or demo groups
let sessions = loadJson(FILES.sessions, []).map((session) => ({
  ...session,
  id: Number(session.id),
  type: session.type || session.login_type || 'sessionid',
  value: session.value || session.sessionid || '',
}));

let groups = loadJson(FILES.groups, []);

const loadedConfig = loadJson(FILES.config, {});
let config = {
  messages: loadedConfig.messages || [],
  groupBaseName: loadedConfig.groupBaseName || 'UPSxGOD VIP Chat',
  delayMin: loadedConfig.delayMin ?? 10,
  delayMax: loadedConfig.delayMax ?? 13,
  roundPause: loadedConfig.roundPause ?? 300,
  renameFrequency: loadedConfig.renameFrequency ?? 3,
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

  if (session.type === 'sessionid' && session.value) {
    ig.state.generateDevice(session.value.substring(0, 10));
    await setCookie(
      ig.state.cookieJar,
      `sessionid=${session.value}; Domain=.instagram.com; Path=/`,
      'https://www.instagram.com',
    );
    const user = await ig.account.currentUser();
    return { ig, user };
  }

  if (session.type === 'credentials' && session.username && session.value) {
    ig.state.generateDevice(session.username);
    await ig.simulate.preLoginFlow();
    const user = await ig.account.login(session.username, session.value);
    return { ig, user };
  }

  return null;
}

async function connectSession(session, announce = true) {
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
    if (session.value && session.status === 'Online') {
      await connectSession(session, false);
    }
  }
  broadcastState();
}

async function fetchGroupsForSession(session) {
  const client = clients.get(session.id);
  if (!client) {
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
  } else {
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

      const onlineSessions = sessions.filter((s) => s.status === 'Online');
      if (onlineSessions.length === 0 || groups.length === 0) {
        addLog('No online sessions or target groups available. Pausing loop for 15 seconds...', 'WARN');
        await new Promise((resolve) => setTimeout(resolve, 15000));
        continue;
      }

      const shouldRename = currentRound > 0 && currentRound % (Number(config.renameFrequency) || 3) === 0;

      for (const session of onlineSessions) {
        if (!botRunning) break;
        const client = clients.get(session.id);
        if (!client) continue;

        for (const group of groups) {
          if (!botRunning) break;
          const messageText = config.messages[messageIndex % config.messages.length];
          messageIndex++;

          try {
            addLog(`Sending message to (${session.username}) -> @${group.name}`, 'SENT');
            await sendToGroup(session, group, messageText);
            stats.totalSent += 1;
            stats.successCount += 1;
            addLog(`Message sent successfully to (${session.username}) -> @${group.name}`, 'SUCCESS');
          } catch (error) {
            stats.errorCount += 1;
            addLog(`Failed to send message from (${session.username}) to @${group.name}: ${error.message}`, 'ERROR');
          }

          const delay = randomDelayMilliseconds();
          await new Promise((resolve) => setTimeout(resolve, delay));
        }

        if (shouldRename && botRunning) {
          const randomEmoji = EMOJIS[Math.floor(Math.random() * EMOJIS.length)];
          const newTitle = `${config.groupBaseName || 'UPSxGOD VIP'} ${randomEmoji}`;
          for (const group of groups) {
            try {
              await renameGroup(group, newTitle, session);
            } catch (error) {
              addLog(`Failed to rename group ${group.id}: ${error.message}`, 'WARN');
            }
          }
        }
      }

      const pauseSeconds = Number(config.roundPause) || 300;
      addLog(`Round #${currentRound} completed. Waiting ${pauseSeconds} seconds before next round...`, 'INFO');
      for (let s = 0; s < pauseSeconds && botRunning; s++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  } catch (error) {
    addLog(`Automation loop error: ${error.message}`, 'ERROR');
  } finally {
    botRunning = false;
    broadcastState();
    addLog('Bot stopped.', 'INFO');
  }
}

// REST Endpoints
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'UPSxGOD', timestamp: new Date().toISOString() });
});

app.get('/api/state', (req, res) => {
  res.json(publicState());
});

app.post('/api/sessions', async (req, res) => {
  const { username, type, sessionid, password } = req.body;
  const loginType = type || 'sessionid';
  let authValue = '';
  let finalUsername = '';

  if (loginType === 'sessionid') {
    authValue = (sessionid || '').trim();
    if (!authValue) {
      return res.status(400).json({ success: false, error: 'Session ID is required' });
    }
    finalUsername = 'pending_session';
  } else {
    finalUsername = (username || '').trim();
    authValue = (password || '').trim();
    if (!finalUsername || !authValue) {
      return res.status(400).json({ success: false, error: 'Username and password are required' });
    }
  }

  const newSession = {
    id: Date.now(),
    username: finalUsername,
    status: 'Offline',
    type: loginType,
    value: authValue,
    lastLogin: null,
    error: null,
  };

  sessions.push(newSession);
  persistSessions();

  const success = await connectSession(newSession);
  if (!success && newSession.status === 'Error') {
    sessions = sessions.filter((session) => session.id !== newSession.id);
    persistSessions();
    broadcastState();
    return res.status(400).json({ success: false, error: newSession.error || 'Failed to authenticate session' });
  }
  broadcastState();
  res.json({ success: true, session: safeSession(newSession), sessions: sessions.map(safeSession) });
});

app.post('/api/sessions/:id/action', async (req, res) => {
  const { id } = req.params;
  const { action } = req.body;
  const session = getSession(id);
  if (!session) {
    return res.status(404).json({ success: false, error: 'Session not found' });
  }

  if (action === 'start' || action === 'play') {
    await connectSession(session);
  } else if (action === 'stop') {
    clients.delete(session.id);
    session.status = 'Offline';
    persistSessions();
    addLog(`Session ${session.username} stopped.`, 'INFO');
  } else if (action === 'delete') {
    clients.delete(session.id);
    sessions = sessions.filter((s) => s.id !== session.id);
    persistSessions();
    addLog(`Session ${session.username} deleted.`, 'INFO');
  }

  broadcastState();
  res.json({ success: true, sessions: sessions.map(safeSession) });
});

app.post('/api/groups', async (req, res) => {
  const { action, thread_id, name, account_id } = req.body;

  if (action === 'auto') {
    const session = getSession(account_id) || sessions.find((s) => s.status === 'Online');
    if (!session) {
      return res.status(400).json({ success: false, error: 'No active online session available to auto-fetch groups' });
    }

    try {
      addLog(`Fetching direct groups for ${session.username}...`, 'INFO');
      const fetched = await fetchGroupsForSession(session);
      for (const item of fetched) {
        if (!groups.some((g) => g.id === item.id)) {
          groups.push(item);
        }
      }
      saveJson(FILES.groups, groups);
      addLog(`Successfully fetched ${fetched.length} groups for ${session.username}`, 'SUCCESS');
      broadcastState();
      return res.json({ success: true, groups });
    } catch (error) {
      addLog(`Failed to fetch groups for ${session.username}: ${error.message}`, 'ERROR');
      return res.status(500).json({ success: false, error: error.message });
    }
  }

  const cleanThreadId = normalizeThreadId(thread_id);
  if (!cleanThreadId) {
    return res.status(400).json({ success: false, error: 'Valid Thread ID or Instagram direct link is required' });
  }

  if (groups.some((g) => g.id === cleanThreadId)) {
    return res.status(400).json({ success: false, error: 'Group already exists in target list' });
  }

  const newGroup = {
    id: cleanThreadId,
    name: name ? name.trim() : `Group ${cleanThreadId}`,
    source: 'Manual',
    account: 'Admin',
    createdAt: new Date().toISOString(),
  };

  groups.push(newGroup);
  saveJson(FILES.groups, groups);
  addLog(`Added manual target group @${newGroup.name} (${newGroup.id})`, 'SUCCESS');
  broadcastState();
  res.json({ success: true, groups });
});

app.delete('/api/groups/:id', (req, res) => {
  const { id } = req.params;
  const group = groups.find((g) => g.id === id);
  groups = groups.filter((g) => g.id !== id);
  saveJson(FILES.groups, groups);
  if (group) {
    addLog(`Removed target group @${group.name}`, 'INFO');
  }
  broadcastState();
  res.json({ success: true, groups });
});

app.post('/api/messages', (req, res) => {
  const { messages } = req.body;
  if (Array.isArray(messages)) {
    config.messages = messages.filter((m) => typeof m === 'string' && m.trim().length > 0);
    saveJson(FILES.config, config);
    addLog('Message templates updated.', 'SUCCESS');
  }
  broadcastState();
  res.json({ success: true, config });
});

app.post('/api/config', (req, res) => {
  const { delayMin, delayMax, roundPause, renameFrequency, groupBaseName } = req.body;
  if (delayMin !== undefined) config.delayMin = Number(delayMin);
  if (delayMax !== undefined) config.delayMax = Number(delayMax);
  if (roundPause !== undefined) config.roundPause = Number(roundPause);
  if (renameFrequency !== undefined) config.renameFrequency = Number(renameFrequency);
  if (groupBaseName !== undefined) config.groupBaseName = String(groupBaseName).trim();

  saveJson(FILES.config, config);
  addLog('Automation configuration updated.', 'SUCCESS');
  broadcastState();
  res.json({ success: true, config });
});

app.post('/api/bot/action', async (req, res) => {
  const { action } = req.body;
  if (action === 'start') {
    if (!botRunning) {
      const onlineCount = sessions.filter((s) => s.status === 'Online').length;
      if (onlineCount === 0) {
        return res.status(400).json({ success: false, error: 'Cannot start bot: No online sessions available' });
      }
      if (groups.length === 0) {
        return res.status(400).json({ success: false, error: 'Cannot start bot: No target groups configured' });
      }
      botRunning = true;
      automationPromise = runAutomationLoop();
    }
  } else if (action === 'stop') {
    botRunning = false;
  }

  broadcastState();
  res.json({ success: true, botRunning, stats });
});

app.post('/api/logs/clear', (req, res) => {
  logs = [];
  persistLogs();
  broadcastState();
  res.json({ success: true, logs });
});

io.on('connection', (socket) => {
  socket.emit('state_update', publicState());
});

// Render keep-alive self ping
function scheduleKeepAlive() {
  const pingUrl = process.env.RENDER_EXTERNAL_URL ? `${process.env.RENDER_EXTERNAL_URL}/api/health` : null;
  if (!pingUrl) return;

  setInterval(async () => {
    try {
      await fetch(pingUrl);
      console.log('[KeepAlive] Self-ping successful');
    } catch (error) {
      console.warn('[KeepAlive] Self-ping failed:', error.message);
    }
  }, 10 * 60 * 1000);
}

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

import.meta.url; // ES module indicator

startServer();

export { app, server, startServer };
