// ==========================================
// KAALA COUNCIL - COMPLETE BACKEND
// ==========================================

require('dotenv').config();
const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const { Pool } = require('pg');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cron = require('node-cron');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: { origin: "*", methods: ["GET", "POST"] },
    transports: ['websocket', 'polling']
});

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const GOD_USER = process.env.GOD_USER;

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
});

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Serve static files from root directory
app.use(express.static(__dirname));

// Ensure upload directories exist
const uploadDirs = ['uploads/profiles', 'uploads/stories', 'uploads/voice'];
uploadDirs.forEach(dir => {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
});

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        let folder = 'uploads/';
        if (file.fieldname === 'profilePhoto') folder += 'profiles/';
        else if (file.fieldname === 'storyMedia') folder += 'stories/';
        else if (file.fieldname === 'voiceNote') folder += 'voice/';
        cb(null, folder);
    },
    filename: (req, file, cb) => {
        const unique = uuidv4() + path.extname(file.originalname);
        cb(null, unique);
    }
});

const upload = multer({
    storage: storage,
    limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE) }
});

const initDb = async () => {
    const client = await pool.connect();
    try {
        await client.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username VARCHAR(50) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                display_name VARCHAR(100) UNIQUE,
                profile_photo TEXT,
                bg_preference VARCHAR(50) DEFAULT 'dark',
                custom_bg TEXT,
                rizz_points INTEGER DEFAULT 0,
                sigma_wins INTEGER DEFAULT 0,
                mewing_streak INTEGER DEFAULT 0,
                last_active TIMESTAMP DEFAULT NOW(),
                is_online BOOLEAN DEFAULT FALSE,
                is_god BOOLEAN DEFAULT FALSE,
                is_blocked BOOLEAN DEFAULT FALSE,
                blocked_until TIMESTAMP,
                custom_labels JSONB DEFAULT '{}',
                sound_enabled BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS messages (
                id SERIAL PRIMARY KEY,
                sender_id INTEGER REFERENCES users(id),
                content TEXT,
                media_url TEXT,
                media_type VARCHAR(20),
                reply_to_id INTEGER,
                is_pinned BOOLEAN DEFAULT FALSE,
                is_deleted BOOLEAN DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS message_reads (
                id SERIAL PRIMARY KEY,
                message_id INTEGER REFERENCES messages(id),
                user_id INTEGER REFERENCES users(id),
                read_at TIMESTAMP DEFAULT NOW(),
                UNIQUE(message_id, user_id)
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS stories (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id),
                media_url TEXT NOT NULL,
                media_type VARCHAR(20) NOT NULL,
                created_at TIMESTAMP DEFAULT NOW(),
                expires_at TIMESTAMP NOT NULL
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS story_views (
                id SERIAL PRIMARY KEY,
                story_id INTEGER REFERENCES stories(id),
                viewer_id INTEGER REFERENCES users(id),
                reaction VARCHAR(50),
                viewed_at TIMESTAMP DEFAULT NOW(),
                UNIQUE(story_id, viewer_id)
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS blocks (
                id SERIAL PRIMARY KEY,
                target_user_id INTEGER REFERENCES users(id),
                initiated_by INTEGER REFERENCES users(id),
                is_active BOOLEAN DEFAULT TRUE,
                expires_at TIMESTAMP NOT NULL,
                votes JSONB DEFAULT '[]',
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS streams (
                id SERIAL PRIMARY KEY,
                host_user_id INTEGER REFERENCES users(id),
                video_url TEXT,
                video_type VARCHAR(20),
                is_active BOOLEAN DEFAULT TRUE,
                current_timestamp FLOAT DEFAULT 0,
                viewers JSONB DEFAULT '[]',
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS stream_messages (
                id SERIAL PRIMARY KEY,
                stream_id INTEGER REFERENCES streams(id),
                user_id INTEGER REFERENCES users(id),
                content TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        const usersList = process.env.USERS.split(',');
        for (const entry of usersList) {
            const [username, password] = entry.split(':');
            const hashed = await bcrypt.hash(password, 10);
            const isGod = username === GOD_USER;
            await client.query(
                `INSERT INTO users (username, password_hash, is_god) 
                 VALUES ($1, $2, $3) 
                 ON CONFLICT (username) DO NOTHING`,
                [username, hashed, isGod]
            );
        }

        console.log('✅ Database initialized');
    } catch (err) {
        console.error('❌ DB init error:', err);
    } finally {
        client.release();
    }
};

initDb();

cron.schedule('0 0 * * *', async () => {
    try {
        await pool.query(
            `DELETE FROM messages WHERE created_at < NOW() - INTERVAL '${process.env.MESSAGE_RETENTION_DAYS} days'`
        );
        console.log('🗑️ Deleted old messages');
    } catch (err) {
        console.error('❌ Message cleanup error:', err);
    }
});

cron.schedule('0 * * * *', async () => {
    try {
        await pool.query(`DELETE FROM stories WHERE expires_at < NOW()`);
        console.log('📸 Deleted expired stories');
    } catch (err) {
        console.error('❌ Story cleanup error:', err);
    }
});

cron.schedule('0 0 * * *', async () => {
    try {
        await pool.query(`UPDATE users SET is_blocked = FALSE, blocked_until = NULL WHERE blocked_until < NOW()`);
        await pool.query(`UPDATE blocks SET is_active = FALSE WHERE expires_at < NOW()`);
        console.log('🔓 Auto-unblocked users');
    } catch (err) {
        console.error('❌ Unblock error:', err);
    }
});

const authenticate = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'Unauthorized' });

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await pool.query('SELECT * FROM users WHERE id = $1', [decoded.userId]);
        if (result.rows.length === 0) return res.status(401).json({ error: 'User not found' });
        req.user = result.rows[0];
        next();
    } catch (err) {
        res.status(401).json({ error: 'Invalid token' });
    }
};

app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;

    try {
        const result = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const user = result.rows[0];
        const valid = await bcrypt.compare(password, user.password_hash);
        if (!valid) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const token = jwt.sign(
            { userId: user.id, username: user.username },
            JWT_SECRET,
            { expiresIn: '30d' }
        );

        await pool.query('UPDATE users SET is_online = TRUE, last_active = NOW() WHERE id = $1', [user.id]);

        res.json({
            token,
            user: {
                id: user.id,
                username: user.username,
                displayName: user.display_name,
                profilePhoto: user.profile_photo,
                isGod: user.is_god,
                soundEnabled: user.sound_enabled
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/auto-login', authenticate, async (req, res) => {
    res.json({
        user: {
            id: req.user.id,
            username: req.user.username,
            displayName: req.user.display_name,
            profilePhoto: req.user.profile_photo,
            isGod: req.user.is_god,
            soundEnabled: req.user.sound_enabled
        }
    });
});

app.post('/api/update-display-name', authenticate, async (req, res) => {
    const { displayName } = req.body;
    const userId = req.user.id;

    if (!displayName || displayName.trim() === '') {
        await pool.query('UPDATE users SET display_name = NULL WHERE id = $1', [userId]);
        return res.json({ success: true, displayName: null });
    }

    try {
        const existing = await pool.query('SELECT id FROM users WHERE display_name = $1 AND id != $2', [displayName, userId]);
        if (existing.rows.length > 0) {
            return res.status(400).json({ error: 'Display name already taken' });
        }

        await pool.query('UPDATE users SET display_name = $1 WHERE id = $2', [displayName, userId]);
        res.json({ success: true, displayName });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/update-profile-photo', authenticate, upload.single('profilePhoto'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const photoUrl = `/uploads/profiles/${req.file.filename}`;
    await pool.query('UPDATE users SET profile_photo = $1 WHERE id = $2', [photoUrl, req.user.id]);
    res.json({ success: true, photoUrl });
});

app.post('/api/update-background', authenticate, async (req, res) => {
    const { bgPreference, customBg } = req.body;
    const userId = req.user.id;

    await pool.query(
        'UPDATE users SET bg_preference = $1, custom_bg = $2 WHERE id = $3',
        [bgPreference || 'dark', customBg || null, userId]
    );
    res.json({ success: true });
});

app.post('/api/toggle-sound', authenticate, async (req, res) => {
    const { enabled } = req.body;
    await pool.query('UPDATE users SET sound_enabled = $1 WHERE id = $2', [enabled, req.user.id]);
    res.json({ success: true });
});

app.get('/api/messages', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT m.*, u.username, u.display_name, u.profile_photo 
             FROM messages m 
             JOIN users u ON m.sender_id = u.id 
             WHERE m.is_deleted = FALSE 
             ORDER BY m.created_at ASC 
             LIMIT 100`
        );

        const messages = await Promise.all(result.rows.map(async (msg) => {
            const reads = await pool.query(
                'SELECT user_id FROM message_reads WHERE message_id = $1',
                [msg.id]
            );
            const readUsers = reads.rows.map(r => r.user_id);
            return { ...msg, readBy: readUsers };
        }));

        res.json(messages);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/messages', authenticate, async (req, res) => {
    const { content, mediaUrl, mediaType, replyToId } = req.body;
    const userId = req.user.id;

    if (req.user.is_blocked) {
        return res.status(403).json({ error: 'You are blocked' });
    }

    try {
        const result = await pool.query(
            `INSERT INTO messages (sender_id, content, media_url, media_type, reply_to_id) 
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [userId, content, mediaUrl, mediaType, replyToId]
        );

        const msg = result.rows[0];
        io.emit('new_message', msg);
        res.json(msg);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/messages/:id/read', authenticate, async (req, res) => {
    const messageId = req.params.id;
    const userId = req.user.id;

    try {
        await pool.query(
            `INSERT INTO message_reads (message_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
            [messageId, userId]
        );

        const reads = await pool.query('SELECT user_id FROM message_reads WHERE message_id = $1', [messageId]);
        const readBy = reads.rows.map(r => r.user_id);

        io.emit('message_read', { messageId, readBy });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/upload-photo', authenticate, upload.single('photo'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const url = `/uploads/${req.file.filename}`;
    res.json({ url });
});

app.post('/api/upload-voice', authenticate, async (req, res) => {
    const { audio } = req.body;
    if (!audio) return res.status(400).json({ error: 'No audio' });

    const buffer = Buffer.from(audio.split(',')[1], 'base64');
    const filename = `voice_${uuidv4()}.webm`;
    const filepath = path.join(__dirname, 'uploads/voice', filename);
    fs.writeFileSync(filepath, buffer);

    res.json({ url: `/uploads/voice/${filename}` });
});

app.post('/api/stories', authenticate, upload.single('storyMedia'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const userId = req.user.id;
    const mediaUrl = `/uploads/stories/${req.file.filename}`;
    const mediaType = req.file.mimetype.startsWith('video') ? 'video' : 'image';
    const expiresAt = new Date(Date.now() + parseInt(process.env.STORY_EXPIRATION_HOURS) * 60 * 60 * 1000);

    try {
        const result = await pool.query(
            `INSERT INTO stories (user_id, media_url, media_type, expires_at) 
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [userId, mediaUrl, mediaType, expiresAt]
        );

        io.emit('new_story', result.rows[0]);
        res.json(result.rows[0]);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/stories', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT s.*, u.username, u.display_name, u.profile_photo 
             FROM stories s 
             JOIN users u ON s.user_id = u.id 
             WHERE s.expires_at > NOW() 
             ORDER BY s.created_at DESC`
        );

        const stories = await Promise.all(result.rows.map(async (story) => {
            const views = await pool.query(
                'SELECT v.*, u.username, u.display_name FROM story_views v JOIN users u ON v.viewer_id = u.id WHERE v.story_id = $1',
                [story.id]
            );
            return { ...story, views: views.rows };
        }));

        res.json(stories);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/stories/:id/view', authenticate, async (req, res) => {
    const storyId = req.params.id;
    const userId = req.user.id;
    const { reaction } = req.body;

    try {
        await pool.query(
            `INSERT INTO story_views (story_id, viewer_id, reaction) VALUES ($1, $2, $3) ON CONFLICT (story_id, viewer_id) 
             DO UPDATE SET reaction = $3, viewed_at = NOW()`,
            [storyId, userId, reaction || null]
        );

        const views = await pool.query(
            'SELECT v.*, u.username, u.display_name FROM story_views v JOIN users u ON v.viewer_id = u.id WHERE v.story_id = $1',
            [storyId]
        );

        io.emit('story_viewed', { storyId, views: views.rows });
        res.json({ success: true, views: views.rows });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/block-vote', authenticate, async (req, res) => {
    const { targetUsername } = req.body;
    const userId = req.user.id;

    const target = await pool.query('SELECT id FROM users WHERE username = $1', [targetUsername]);
    if (target.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
    }

    const targetUserId = target.rows[0].id;
    if (userId === targetUserId) {
        return res.status(400).json({ error: 'Cannot vote to block yourself' });
    }

    try {
        const existing = await pool.query(
            'SELECT * FROM blocks WHERE target_user_id = $1 AND is_active = TRUE',
            [targetUserId]
        );

        let blockId;
        if (existing.rows.length === 0) {
            const expiresAt = new Date();
            expiresAt.setHours(24, 0, 0, 0);
            const result = await pool.query(
                `INSERT INTO blocks (target_user_id, initiated_by, expires_at, votes) 
                 VALUES ($1, $2, $3, $4) RETURNING id`,
                [targetUserId, userId, expiresAt, JSON.stringify([])]
            );
            blockId = result.rows[0].id;
            io.emit('block_vote_started', { targetUserId, initiatedBy: userId });
        } else {
            blockId = existing.rows[0].id;
        }

        const allUsers = await pool.query('SELECT id FROM users WHERE id != $1', [targetUserId]);
        const totalVoters = allUsers.rows.length;

        const block = await pool.query('SELECT votes FROM blocks WHERE id = $1', [blockId]);
        const currentVotes = block.rows[0].votes || [];
        const yesVotes = currentVotes.filter(v => v.vote === true).length;

        const message = `🗳️ Council vote to block @${targetUsername}: ${yesVotes}/${totalVoters} votes. Click button.jpg to vote.`;
        await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, message]);
        io.emit('new_message', { sender_id: 1, content: message });

        res.json({ success: true, blockId, totalVoters, currentVotes: yesVotes });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/block-vote/:id/cast', authenticate, async (req, res) => {
    const blockId = req.params.id;
    const userId = req.user.id;
    const { vote } = req.body;

    try {
        const block = await pool.query('SELECT * FROM blocks WHERE id = $1 AND is_active = TRUE', [blockId]);
        if (block.rows.length === 0) {
            return res.status(404).json({ error: 'Block vote not found' });
        }

        const targetUserId = block.rows[0].target_user_id;
        if (userId === targetUserId) {
            return res.status(400).json({ error: 'Cannot vote on your own block' });
        }

        let votes = block.rows[0].votes || [];
        const existingIndex = votes.findIndex(v => v.userId === userId);
        if (existingIndex >= 0) {
            votes[existingIndex].vote = vote;
        } else {
            votes.push({ userId, vote });
        }

        await pool.query('UPDATE blocks SET votes = $1 WHERE id = $2', [JSON.stringify(votes), blockId]);

        const allUsers = await pool.query('SELECT id FROM users WHERE id != $1', [targetUserId]);
        const totalVoters = allUsers.rows.length;
        const yesVotes = votes.filter(v => v.vote === true).length;
        const noVotes = votes.filter(v => v.vote === false).length;

        if (votes.length === totalVoters) {
            if (yesVotes === totalVoters) {
                const expiresAt = new Date();
                expiresAt.setHours(24, 0, 0, 0);
                await pool.query(
                    'UPDATE users SET is_blocked = TRUE, blocked_until = $1 WHERE id = $2',
                    [expiresAt, targetUserId]
                );
                await pool.query('UPDATE blocks SET is_active = FALSE WHERE id = $1', [blockId]);
                io.emit('user_blocked', { userId: targetUserId, expiresAt });
                const msg = `⛔ User has been blocked by the Council until midnight.`;
                await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
                io.emit('new_message', { sender_id: 1, content: msg });
            } else if (noVotes === totalVoters) {
                await pool.query('UPDATE blocks SET is_active = FALSE WHERE id = $1', [blockId]);
                const msg = `❌ Block vote failed. Council decided not to block.`;
                await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
                io.emit('new_message', { sender_id: 1, content: msg });
            }
        }

        res.json({ success: true, votes: votes.length, total: totalVoters });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/god-block', authenticate, async (req, res) => {
    if (!req.user.is_god) {
        return res.status(403).json({ error: 'Only Nakul can do this' });
    }

    const { targetUsername, action } = req.body;
    const target = await pool.query('SELECT id FROM users WHERE username = $1', [targetUsername]);
    if (target.rows.length === 0) {
        return res.status(404).json({ error: 'User not found' });
    }

    const targetUserId = target.rows[0].id;

    try {
        if (action === 'block') {
            const expiresAt = new Date();
            expiresAt.setHours(24, 0, 0, 0);
            await pool.query('UPDATE users SET is_blocked = TRUE, blocked_until = $1 WHERE id = $2', [expiresAt, targetUserId]);
            const msg = `⚡ God Mode: @${targetUsername} has been instantly blocked by Nakul.`;
            await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
            io.emit('new_message', { sender_id: 1, content: msg });
            io.emit('user_blocked', { userId: targetUserId, expiresAt });
        } else if (action === 'unblock') {
            await pool.query('UPDATE users SET is_blocked = FALSE, blocked_until = NULL WHERE id = $1', [targetUserId]);
            const msg = `⚡ God Mode: @${targetUsername} has been instantly unblocked by Nakul.`;
            await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
            io.emit('new_message', { sender_id: 1, content: msg });
            io.emit('user_unblocked', { userId: targetUserId });
        }

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams', authenticate, async (req, res) => {
    const { videoUrl, videoType } = req.body;
    const userId = req.user.id;

    try {
        const result = await pool.query(
            `INSERT INTO streams (host_user_id, video_url, video_type, viewers) 
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [userId, videoUrl, videoType, JSON.stringify([])]
        );

        const stream = result.rows[0];
        io.emit('stream_created', stream);
        res.json(stream);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/streams', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT s.*, u.username, u.display_name FROM streams s 
             JOIN users u ON s.host_user_id = u.id 
             WHERE s.is_active = TRUE`
        );
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/join', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const userId = req.user.id;

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1 AND is_active = TRUE', [streamId]);
        if (stream.rows.length === 0) {
            return res.status(404).json({ error: 'Stream not found' });
        }

        let viewers = stream.rows[0].viewers || [];
        if (!viewers.includes(userId)) {
            viewers.push(userId);
        }

        await pool.query('UPDATE streams SET viewers = $1 WHERE id = $2', [JSON.stringify(viewers), streamId]);
        io.emit('stream_joined', { streamId, userId });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/sync', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const { action, timestamp } = req.body;
    const userId = req.user.id;

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1 AND is_active = TRUE', [streamId]);
        if (stream.rows.length === 0) return res.status(404).json({ error: 'Stream not found' });

        if (stream.rows[0].host_user_id !== userId) {
            return res.status(403).json({ error: 'Only the host can control the stream' });
        }

        await pool.query('UPDATE streams SET current_timestamp = $1 WHERE id = $2', [timestamp || 0, streamId]);
        io.emit('stream_sync', { streamId, action, timestamp });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/end', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const userId = req.user.id;

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1', [streamId]);
        if (stream.rows.length === 0) return res.status(404).json({ error: 'Stream not found' });

        if (stream.rows[0].host_user_id !== userId) {
            return res.status(403).json({ error: 'Only the host can end the stream' });
        }

        await pool.query('UPDATE streams SET is_active = FALSE WHERE id = $1', [streamId]);
        io.emit('stream_ended', { streamId });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: 'Server error' });
    }
});

io.on('connection', (socket) => {
    console.log('🟢 User connected:', socket.id);

    socket.on('user_online', async (userId) => {
        await pool.query('UPDATE users SET is_online = TRUE, last_active = NOW() WHERE id = $1', [userId]);
        io.emit('status_update', { userId, isOnline: true });
    });

    socket.on('user_offline', async (userId) => {
        await pool.query('UPDATE users SET is_online = FALSE WHERE id = $1', [userId]);
        io.emit('status_update', { userId, isOnline: false });
    });

    socket.on('typing', (data) => {
        socket.broadcast.emit('user_typing', data);
    });

    socket.on('new_message', (message) => {
        io.emit('new_message', message);
    });

    socket.on('message_read', (data) => {
        io.emit('message_read', data);
    });

    socket.on('story_viewed', (data) => {
        io.emit('story_viewed', data);
    });

    socket.on('stream_sync', (data) => {
        socket.broadcast.emit('stream_sync', data);
    });

    socket.on('stream_message', (data) => {
        io.emit('stream_message', data);
    });

    socket.on('disconnect', () => {
        console.log('🔴 User disconnected:', socket.id);
    });
});

server.listen(PORT, () => {
    console.log(`🚀 Kaala Council running on port ${PORT}`);
    console.log(`📍 http://localhost:${PORT}`);
});