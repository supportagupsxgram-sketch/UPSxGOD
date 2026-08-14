# Project TODO - UPSxGOD Panel (Node.js)

- [x] Clean up Python files and setup Node.js/Express + Socket.io + instagram-private-api structure
- [x] Implement Express server with persistent session store and background automation loop
- [x] Implement Instagram group fetching (auto + manual thread IDs)
- [x] Implement rotating message loop with delay (10-13s between groups, 5 min between rounds)
- [x] Implement every 3rd round group renaming (base name + random emoji)
- [x] Implement real-time WebSocket logs and stats broadcasting
- [x] Implement Render self-ping keep-alive
- [x] Build UPSxGOD dark purple/black UI matching reference screenshot
- [x] Remove all hardcoded dummy demo sessions, groups, and logs
- [x] Enforce clean zero-state startup (0 sessions, 0 groups, 0 messages, STOPPED status)
- [x] Push clean-state fix to GitHub and trigger manual Render deployment via API
- [x] Verify https://upsxgod.onrender.com/api/state returns clean zero-state (0 sessions, 0 groups)
