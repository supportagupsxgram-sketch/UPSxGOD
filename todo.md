# Project TODO - UPSxGOD Panel (Node.js)

- [x] Clean up Python files and setup Node.js/Express + Socket.io + instagram-private-api structure
- [x] Implement Express server with persistent session store and background automation loop
- [x] Implement Instagram group fetching (auto + manual thread IDs)
- [x] Implement rotating message loop with delay (10-13s between groups, 5 min between rounds)
- [x] Implement every 3rd round group renaming (base name + random emoji)
- [x] Implement real-time WebSocket logs and stats broadcasting
- [x] Implement Render self-ping keep-alive
- [x] Build UPSxGOD dark purple/black UI matching reference screenshot
- [x] Test locally and save checkpoint
- [x] Prepare Render deployment archive and notes
- [x] Create public GitHub repository and push UPSxGOD
- [x] Create Render web service with Node.js runtime and free plan
- [x] Verify https://upsxgod.onrender.com/api/health returns HTTP 200
- [ ] Remove hardcoded dummy sessions, groups, messages, and persisted demo state
- [ ] Enforce clean startup with zero stats and STOPPED bot status
- [ ] Verify only user-added sessions appear and push the clean-state fix to GitHub
