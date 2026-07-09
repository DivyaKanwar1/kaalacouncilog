// ==========================================
// KAALA COUNCIL - PRODUCTION SERVER// RENDER.COM OPTIMIZED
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

// ==========================================
// INITIALIZATION
// ==========================================

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000
});

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'kaala_council_secret_key_change_this';
const GOD_USER = process.env.GOD_USER || 'Nakul';

// ==========================================
// DATABASE CONNECTION (RENDER OPTIMIZED)
// ==========================================

// Check if DATABASE_URL exists
if (!process.env.DATABASE_URL) {
    console.error('❌ FATAL: DATABASE_URL is not set in environment variables.');
    console.error('💡 Please add it in Render Dashboard → Web Service → Environment');
    process.exit(1);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: false // Required for Render PostgreSQL
    },
    max: 20, // Maximum number of clients in pool
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
});

// Test database connection with retry
const testDbConnection = async (retries = 5, delay = 3000) => {
    for (let i = 0; i < retries; i++) {
        try {
            const client = await pool.connect();
            await client.query('SELECT NOW()');
            client.release();
            console.log('✅ Database connected successfully');
            return true;
        } catch (err) {
            console.log(`⏳ Database connection attempt ${i + 1}/${retries} failed: ${err.message}`);
            if (i < retries - 1) {
                console.log(`🔄 Retrying in ${delay/1000} seconds...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                console.error('❌ All database connection attempts failed.');
                console.error('💡 Make sure DATABASE_URL is correct in Render environment variables.');
                console.error('💡 Check that your PostgreSQL database is created and running.');
                return false;
            }
        }
    }
};

// ==========================================
// MIDDLEWARE
// ==========================================

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Serve static files from root directory
app.use(express.static(__dirname));

// Serve uploaded files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ==========================================
// FILE UPLOAD CONFIGURATION
// ==========================================

// Ensure upload directories exist
const uploadDirs = ['uploads/profiles', 'uploads/stories', 'uploads/voice', 'uploads/photos'];
uploadDirs.forEach(dir => {
    const fullPath = path.join(__dirname, dir);
    if (!fs.existsSync(fullPath)) {
        fs.mkdirSync(fullPath, { recursive: true });
        console.log(`📁 Created directory: ${dir}`);
    }
});

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        let folder = 'uploads/';
        if (file.fieldname === 'profilePhoto') folder += 'profiles/';
        else if (file.fieldname === 'storyMedia') folder += 'stories/';
        else if (file.fieldname === 'voiceNote') folder += 'voice/';
        else if (file.fieldname === 'photo') folder += 'photos/';
        cb(null, folder);
    },
    filename: (req, file, cb) => {
        const unique = uuidv4() + path.extname(file.originalname);
        cb(null, unique);
    }
});

const upload = multer({
    storage: storage,
    limits: {
        fileSize: parseInt(process.env.MAX_FILE_SIZE) || 15728640
    },
    fileFilter: (req, file, cb) => {
        // Allow images, videos, and audio
        if (file.mimetype.startsWith('image/') || 
            file.mimetype.startsWith('video/') || 
            file.mimetype.startsWith('audio/')) {
            cb(null, true);
        } else {
            cb(new Error('File type not supported'), false);
        }
    }
});

// ==========================================
// DATABASE INITIALIZATION
// ==========================================

const initDatabase = async () => {
    const client = await pool.connect();
    try {
        console.log('🔄 Initializing database tables...');

        // Users table
        await client.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username VARCHAR(50) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                display_name VARCHAR(100) UNIQUE,
                profile_photo TEXT,
                bg_preference VARCHAR(50) DEFAULT 'dark',
                custom_bg TEXT,
                current_game VARCHAR(100),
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

        // Messages table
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

        // Message reads (for double ticks)
        await client.query(`
            CREATE TABLE IF NOT EXISTS message_reads (
                id SERIAL PRIMARY KEY,
                message_id INTEGER REFERENCES messages(id),
                user_id INTEGER REFERENCES users(id),
                read_at TIMESTAMP DEFAULT NOW(),
                UNIQUE(message_id, user_id)
            );
        `);

        // Stories table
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

        // Story views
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

        // Blocks (vote-based)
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

        // Streams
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

        // Stream messages
        await client.query(`
            CREATE TABLE IF NOT EXISTS stream_messages (
                id SERIAL PRIMARY KEY,
                stream_id INTEGER REFERENCES streams(id),
                user_id INTEGER REFERENCES users(id),
                content TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // Matches (gaming)
        await client.query(`
            CREATE TABLE IF NOT EXISTS matches (
                id SERIAL PRIMARY KEY,
                game_name VARCHAR(100),
                score VARCHAR(50),
                recap_text TEXT,
                mvp_id INTEGER REFERENCES users(id),
                participants JSONB,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // LFG Rooms
        await client.query(`
            CREATE TABLE IF NOT EXISTS lfg_rooms (
                id SERIAL PRIMARY KEY,
                name VARCHAR(100),
                game VARCHAR(100),
                created_by INTEGER REFERENCES users(id),
                max_players INTEGER DEFAULT 5,
                current_players JSONB DEFAULT '[]',
                is_active BOOLEAN DEFAULT TRUE,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // Squad Locker
        await client.query(`
            CREATE TABLE IF NOT EXISTS squad_locker (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id),
                title VARCHAR(100),
                content TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            );
        `);

        // Insert default users from .env
        const usersList = process.env.USERS ? process.env.USERS.split(',') : [];
        let userCount = 0;
        for (const entry of usersList) {
            const [username, password] = entry.split(':');
            if (username && password) {
                const hashed = await bcrypt.hash(password, 10);
                const isGod = username === GOD_USER;
                const result = await client.query(
                    `INSERT INTO users (username, password_hash, is_god) 
                     VALUES ($1, $2, $3) 
                     ON CONFLICT (username) DO NOTHING`,
                    [username.trim(), hashed, isGod]
                );
                if (result.rowCount > 0) userCount++;
            }
        }

        console.log(`✅ Database initialized: ${userCount} users inserted`);
        return true;
    } catch (err) {
        console.error('❌ Database initialization error:', err.message);
        return false;
    } finally {
        client.release();
    }
};

// ==========================================
// AUTHENTICATION MIDDLEWARE
// ==========================================

const authenticate = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
        return res.status(401).json({ error: 'Unauthorized: No token provided' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const result = await pool.query('SELECT * FROM users WHERE id = $1', [decoded.userId]);
        
        if (result.rows.length === 0) {
            return res.status(401).json({ error: 'Unauthorized: User not found' });
        }
        
        req.user = result.rows[0];
        next();
    } catch (err) {
        if (err.name === 'TokenExpiredError') {
            return res.status(401).json({ error: 'Unauthorized: Token expired' });
        }
        return res.status(401).json({ error: 'Unauthorized: Invalid token' });
    }
};

// ==========================================
// API ROUTES
// ==========================================

// ---- HEALTH CHECK ----
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: new Date().toISOString(),
        database: pool.totalCount > 0 ? 'connected' : 'disconnected'
    });
});

// ---- AUTH ----
app.post('/api/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: 'Username and password required' });
    }

    try {
        const result = await pool.query('SELECT * FROM users WHERE username = $1', [username.trim()]);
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

        // Emit online status via Socket.io
        io.emit('status_update', { userId: user.id, isOnline: true });

        res.json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                displayName: user.display_name,
                profilePhoto: user.profile_photo,
                isGod: user.is_god,
                soundEnabled: user.sound_enabled,
                isBlocked: user.is_blocked
            }
        });
    } catch (err) {
        console.error('Login error:', err);
        res.status(500).json({ error: 'Server error during login' });
    }
});

app.post('/api/auto-login', authenticate, async (req, res) => {
    try {
        await pool.query('UPDATE users SET is_online = TRUE, last_active = NOW() WHERE id = $1', [req.user.id]);
        res.json({
            success: true,
            user: {
                id: req.user.id,
                username: req.user.username,
                displayName: req.user.display_name,
                profilePhoto: req.user.profile_photo,
                isGod: req.user.is_god,
                soundEnabled: req.user.sound_enabled,
                isBlocked: req.user.is_blocked
            }
        });
    } catch (err) {
        console.error('Auto-login error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- USERS ----
app.get('/api/users', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT id, username, display_name, profile_photo, is_online, is_god, is_blocked FROM users'
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Get users error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/update-display-name', authenticate, async (req, res) => {
    const { displayName } = req.body;
    const userId = req.user.id;

    try {
        if (!displayName || displayName.trim() === '') {
            await pool.query('UPDATE users SET display_name = NULL WHERE id = $1', [userId]);
            return res.json({ success: true, displayName: null });
        }

        const trimmed = displayName.trim();
        const existing = await pool.query(
            'SELECT id FROM users WHERE display_name = $1 AND id != $2',
            [trimmed, userId]
        );
        
        if (existing.rows.length > 0) {
            return res.status(400).json({ error: 'Display name already taken' });
        }

        await pool.query('UPDATE users SET display_name = $1 WHERE id = $2', [trimmed, userId]);
        res.json({ success: true, displayName: trimmed });
    } catch (err) {
        console.error('Update display name error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/update-profile-photo', authenticate, upload.single('profilePhoto'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }

    try {
        const photoUrl = `/uploads/profiles/${req.file.filename}`;
        await pool.query('UPDATE users SET profile_photo = $1 WHERE id = $2', [photoUrl, req.user.id]);
        res.json({ success: true, photoUrl });
    } catch (err) {
        console.error('Update profile photo error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/update-background', authenticate, async (req, res) => {
    const { bgPreference, customBg } = req.body;
    const userId = req.user.id;

    try {
        await pool.query(
            'UPDATE users SET bg_preference = $1, custom_bg = $2 WHERE id = $3',
            [bgPreference || 'dark', customBg || null, userId]
        );
        res.json({ success: true });
    } catch (err) {
        console.error('Update background error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/toggle-sound', authenticate, async (req, res) => {
    const { enabled } = req.body;
    try {
        await pool.query('UPDATE users SET sound_enabled = $1 WHERE id = $2', [enabled, req.user.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Toggle sound error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/update-game-status', authenticate, async (req, res) => {
    const { game } = req.body;
    try {
        await pool.query('UPDATE users SET current_game = $1 WHERE id = $2', [game || null, req.user.id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Update game status error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- MESSAGES ----
app.get('/api/messages', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT m.*, u.username, u.display_name, u.profile_photo 
             FROM messages m 
             JOIN users u ON m.sender_id = u.id 
             WHERE m.is_deleted = FALSE 
             ORDER BY m.created_at ASC 
             LIMIT 200`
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
        console.error('Get messages error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/messages', authenticate, async (req, res) => {
    const { content, mediaUrl, mediaType, replyToId } = req.body;
    const userId = req.user.id;

    if (req.user.is_blocked) {
        return res.status(403).json({ error: 'You are blocked from sending messages' });
    }

    try {
        const result = await pool.query(
            `INSERT INTO messages (sender_id, content, media_url, media_type, reply_to_id) 
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [userId, content || null, mediaUrl || null, mediaType || null, replyToId || null]
        );

        const msg = result.rows[0];
        
        // Get sender info
        const senderResult = await pool.query(
            'SELECT username, display_name FROM users WHERE id = $1',
            [userId]
        );
        const sender = senderResult.rows[0];
        msg.username = sender.username;
        msg.display_name = sender.display_name;
        msg.readBy = [];

        io.emit('new_message', msg);
        res.json(msg);
    } catch (err) {
        console.error('Send message error:', err);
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
        console.error('Mark message read error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/messages/:id/pin', authenticate, async (req, res) => {
    const messageId = req.params.id;
    try {
        await pool.query('UPDATE messages SET is_pinned = TRUE WHERE id = $1', [messageId]);
        io.emit('message_pinned', { messageId });
        res.json({ success: true });
    } catch (err) {
        console.error('Pin message error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- PHOTO UPLOAD ----
app.post('/api/upload-photo', authenticate, upload.single('photo'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }

    const fileSize = req.file.size;
    if (fileSize > 5 * 1024 * 1024) {
        fs.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'File too large. Maximum 5 MB.' });
    }

    if (!req.file.mimetype.startsWith('image/')) {
        fs.unlinkSync(req.file.path);
        return res.status(400).json({ error: 'Only images are allowed.' });
    }

    const url = `/uploads/photos/${req.file.filename}`;
    res.json({ url });
});

// ---- VOICE NOTES ----
app.post('/api/upload-voice', authenticate, async (req, res) => {
    const { audio } = req.body;
    if (!audio) {
        return res.status(400).json({ error: 'No audio provided' });
    }

    try {
        const buffer = Buffer.from(audio.split(',')[1], 'base64');
        const filename = `voice_${uuidv4()}.webm`;
        const filepath = path.join(__dirname, 'uploads/voice', filename);
        fs.writeFileSync(filepath, buffer);

        // Check duration (approximately 7 seconds)
        // WebM files are ~10KB per second, so 7 seconds ≈ 70KB
        if (buffer.length > 100 * 1024) {
            fs.unlinkSync(filepath);
            return res.status(400).json({ error: 'Voice note too long. Maximum 7 seconds.' });
        }

        res.json({ url: `/uploads/voice/${filename}` });
    } catch (err) {
        console.error('Upload voice error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- STORIES ----
app.post('/api/stories', authenticate, upload.single('storyMedia'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }

    try {
        const userId = req.user.id;
        const mediaUrl = `/uploads/stories/${req.file.filename}`;
        const mediaType = req.file.mimetype.startsWith('video') ? 'video' : 'image';
        const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

        const result = await pool.query(
            `INSERT INTO stories (user_id, media_url, media_type, expires_at) 
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [userId, mediaUrl, mediaType, expiresAt]
        );

        const story = result.rows[0];
        
        // Get user info
        const userResult = await pool.query(
            'SELECT username, display_name, profile_photo FROM users WHERE id = $1',
            [userId]
        );
        story.username = userResult.rows[0].username;
        story.display_name = userResult.rows[0].display_name;
        story.profile_photo = userResult.rows[0].profile_photo;
        story.views = [];

        io.emit('new_story', story);
        res.json(story);
    } catch (err) {
        console.error('Create story error:', err);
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
                `SELECT v.*, u.username, u.display_name 
                 FROM story_views v 
                 JOIN users u ON v.viewer_id = u.id 
                 WHERE v.story_id = $1`,
                [story.id]
            );
            return { ...story, views: views.rows };
        }));

        res.json(stories);
    } catch (err) {
        console.error('Get stories error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/stories/:id/view', authenticate, async (req, res) => {
    const storyId = req.params.id;
    const userId = req.user.id;
    const { reaction } = req.body;

    try {
        await pool.query(
            `INSERT INTO story_views (story_id, viewer_id, reaction) 
             VALUES ($1, $2, $3) 
             ON CONFLICT (story_id, viewer_id) 
             DO UPDATE SET reaction = $3, viewed_at = NOW()`,
            [storyId, userId, reaction || null]
        );

        const views = await pool.query(
            `SELECT v.*, u.username, u.display_name 
             FROM story_views v 
             JOIN users u ON v.viewer_id = u.id 
             WHERE v.story_id = $1`,
            [storyId]
        );

        io.emit('story_viewed', { storyId, views: views.rows });
        res.json({ success: true, views: views.rows });
    } catch (err) {
        console.error('Story view error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- BLOCK VOTE ----
app.post('/api/block-vote', authenticate, async (req, res) => {
    const { targetUsername } = req.body;
    const userId = req.user.id;

    if (!targetUsername) {
        return res.status(400).json({ error: 'Target username required' });
    }

    try {
        const target = await pool.query('SELECT id FROM users WHERE username = $1', [targetUsername.trim()]);
        if (target.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        const targetUserId = target.rows[0].id;
        if (userId === targetUserId) {
            return res.status(400).json({ error: 'Cannot vote to block yourself' });
        }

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
        console.error('Block vote error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/block-vote/:id/cast', authenticate, async (req, res) => {
    const blockId = req.params.id;
    const userId = req.user.id;
    const { vote } = req.body;

    if (typeof vote !== 'boolean') {
        return res.status(400).json({ error: 'Vote must be true or false' });
    }

    try {
        const block = await pool.query('SELECT * FROM blocks WHERE id = $1 AND is_active = TRUE', [blockId]);
        if (block.rows.length === 0) {
            return res.status(404).json({ error: 'Block vote not found or already closed' });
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
                
                const targetUser = await pool.query('SELECT username FROM users WHERE id = $1', [targetUserId]);
                const msg = `⛔ @${targetUser.rows[0].username} has been blocked by the Council until midnight.`;
                await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
                io.emit('new_message', { sender_id: 1, content: msg });
            } else if (noVotes === totalVoters) {
                await pool.query('UPDATE blocks SET is_active = FALSE WHERE id = $1', [blockId]);
                const targetUser = await pool.query('SELECT username FROM users WHERE id = $1', [targetUserId]);
                const msg = `❌ Block vote for @${targetUser.rows[0].username} failed. Council decided not to block.`;
                await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
                io.emit('new_message', { sender_id: 1, content: msg });
            }
        }

        res.json({ success: true, votes: votes.length, total: totalVoters });
    } catch (err) {
        console.error('Cast vote error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- GOD MODE (Nakul only) ----
app.post('/api/god-block', authenticate, async (req, res) => {
    if (!req.user.is_god) {
        return res.status(403).json({ error: 'Only Nakul can use God Mode' });
    }

    const { targetUsername, action } = req.body;
    if (!targetUsername || !action) {
        return res.status(400).json({ error: 'Target username and action required' });
    }

    try {
        const target = await pool.query('SELECT id, username FROM users WHERE username = $1', [targetUsername.trim()]);
        if (target.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }

        const targetUserId = target.rows[0].id;
        const targetName = target.rows[0].username;

        if (action === 'block') {
            const expiresAt = new Date();
            expiresAt.setHours(24, 0, 0, 0);
            await pool.query(
                'UPDATE users SET is_blocked = TRUE, blocked_until = $1 WHERE id = $2',
                [expiresAt, targetUserId]
            );
            const msg = `⚡ God Mode: @${targetName} has been instantly blocked by Nakul.`;
            await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
            io.emit('new_message', { sender_id: 1, content: msg });
            io.emit('user_blocked', { userId: targetUserId, expiresAt });
        } else if (action === 'unblock') {
            await pool.query(
                'UPDATE users SET is_blocked = FALSE, blocked_until = NULL WHERE id = $1',
                [targetUserId]
            );
            const msg = `⚡ God Mode: @${targetName} has been instantly unblocked by Nakul.`;
            await pool.query('INSERT INTO messages (sender_id, content) VALUES ($1, $2)', [1, msg]);
            io.emit('new_message', { sender_id: 1, content: msg });
            io.emit('user_unblocked', { userId: targetUserId });
        } else {
            return res.status(400).json({ error: 'Action must be "block" or "unblock"' });
        }

        res.json({ success: true });
    } catch (err) {
        console.error('God mode error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- STREAMS ----
app.post('/api/streams', authenticate, async (req, res) => {
    const { videoUrl, videoType } = req.body;
    const userId = req.user.id;

    if (!videoUrl) {
        return res.status(400).json({ error: 'Video URL required' });
    }

    try {
        const result = await pool.query(
            `INSERT INTO streams (host_user_id, video_url, video_type, viewers) 
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [userId, videoUrl, videoType || 'youtube', JSON.stringify([])]
        );

        const stream = result.rows[0];
        const userResult = await pool.query('SELECT username, display_name FROM users WHERE id = $1', [userId]);
        stream.username = userResult.rows[0].username;
        stream.display_name = userResult.rows[0].display_name;

        io.emit('stream_created', stream);
        res.json(stream);
    } catch (err) {
        console.error('Create stream error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/streams', authenticate, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT s.*, u.username, u.display_name 
             FROM streams s 
             JOIN users u ON s.host_user_id = u.id 
             WHERE s.is_active = TRUE`
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Get streams error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/join', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const userId = req.user.id;

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1 AND is_active = TRUE', [streamId]);
        if (stream.rows.length === 0) {
            return res.status(404).json({ error: 'Stream not found or inactive' });
        }

        let viewers = stream.rows[0].viewers || [];
        if (!viewers.includes(userId)) {
            viewers.push(userId);
        }

        await pool.query('UPDATE streams SET viewers = $1 WHERE id = $2', [JSON.stringify(viewers), streamId]);
        io.emit('stream_joined', { streamId, userId });
        res.json({ success: true });
    } catch (err) {
        console.error('Join stream error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/sync', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const { action, timestamp } = req.body;
    const userId = req.user.id;

    if (!action) {
        return res.status(400).json({ error: 'Action required (play/pause/seek)' });
    }

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1 AND is_active = TRUE', [streamId]);
        if (stream.rows.length === 0) {
            return res.status(404).json({ error: 'Stream not found' });
        }

        if (stream.rows[0].host_user_id !== userId) {
            return res.status(403).json({ error: 'Only the host can control the stream' });
        }

        await pool.query('UPDATE streams SET current_timestamp = $1 WHERE id = $2', [timestamp || 0, streamId]);
        io.emit('stream_sync', { streamId, action, timestamp: timestamp || 0 });
        res.json({ success: true });
    } catch (err) {
        console.error('Stream sync error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/streams/:id/end', authenticate, async (req, res) => {
    const streamId = req.params.id;
    const userId = req.user.id;

    try {
        const stream = await pool.query('SELECT * FROM streams WHERE id = $1', [streamId]);
        if (stream.rows.length === 0) {
            return res.status(404).json({ error: 'Stream not found' });
        }

        if (stream.rows[0].host_user_id !== userId) {
            return res.status(403).json({ error: 'Only the host can end the stream' });
        }

        await pool.query('UPDATE streams SET is_active = FALSE WHERE id = $1', [streamId]);
        io.emit('stream_ended', { streamId });
        res.json({ success: true });
    } catch (err) {
        console.error('End stream error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ---- SEARCH ----
app.get('/api/search', authenticate, async (req, res) => {
    const { q } = req.query;
    if (!q || q.trim().length < 2) {
        return res.status(400).json({ error: 'Search query must be at least 2 characters' });
    }

    try {
        const result = await pool.query(
            `SELECT m.*, u.username, u.display_name 
             FROM messages m 
             JOIN users u ON m.sender_id = u.id 
             WHERE m.is_deleted = FALSE 
             AND m.content ILIKE $1 
             ORDER BY m.created_at DESC 
             LIMIT 50`,
            [`%${q.trim()}%`]
        );
        res.json(result.rows);
    } catch (err) {
        console.error('Search error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==========================================
// CRON JOBS (Scheduled Tasks)
// ==========================================

// Delete messages older than 2 days (runs daily at midnight)
cron.schedule('0 0 * * *', async () => {
    try {
        const result = await pool.query(`DELETE FROM messages WHERE created_at < NOW() - INTERVAL '2 days'`);
        console.log(`🗑️ Deleted ${result.rowCount} old messages`);
    } catch (err) {
        console.error('❌ Message cleanup error:', err.message);
    }
});

// Delete expired stories (runs every hour)
cron.schedule('0 * * * *', async () => {
    try {
        const result = await pool.query(`DELETE FROM stories WHERE expires_at < NOW()`);
        if (result.rowCount > 0) {
            console.log(`📸 Deleted ${result.rowCount} expired stories`);
        }
    } catch (err) {
        console.error('❌ Story cleanup error:', err.message);
    }
});

// Auto-unblock users at midnight
cron.schedule('0 0 * * *', async () => {
    try {
        const result1 = await pool.query(
            `UPDATE users SET is_blocked = FALSE, blocked_until = NULL WHERE blocked_until < NOW()`
        );
        const result2 = await pool.query(
            `UPDATE blocks SET is_active = FALSE WHERE expires_at < NOW()`
        );
        if (result1.rowCount > 0 || result2.rowCount > 0) {
            console.log(`🔓 Auto-unblocked ${result1.rowCount} users, closed ${result2.rowCount} block votes`);
        }
    } catch (err) {
        console.error('❌ Unblock error:', err.message);
    }
});

// ==========================================
// SOCKET.IO EVENTS
// ==========================================

io.on('connection', (socket) => {
    console.log('🟢 User connected:', socket.id);

    socket.on('user_online', async (userId) => {
        try {
            await pool.query('UPDATE users SET is_online = TRUE, last_active = NOW() WHERE id = $1', [userId]);
            io.emit('status_update', { userId, isOnline: true });
        } catch (err) {
            console.error('User online error:', err);
        }
    });

    socket.on('user_offline', async (userId) => {
        try {
            await pool.query('UPDATE users SET is_online = FALSE WHERE id = $1', [userId]);
            io.emit('status_update', { userId, isOnline: false });
        } catch (err) {
            console.error('User offline error:', err);
        }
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

// ==========================================
// START SERVER
// ==========================================

const startServer = async () => {
    console.log('🚀 Starting Kaala Council server...');
    console.log(`📦 Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`🌐 Port: ${PORT}`);

    // Test database connection
    const dbConnected = await testDbConnection();
    if (!dbConnected) {
        console.error('❌ Cannot start server without database connection.');
        console.error('💡 Please check your DATABASE_URL environment variable.');
        console.error('💡 Create a PostgreSQL database on Render and add the URL.');
        process.exit(1);
    }

    // Initialize database tables
    const dbInitialized = await initDatabase();
    if (!dbInitialized) {
        console.warn('⚠️ Database initialization had issues, but server will continue.');
        console.warn('💡 Some features may not work until tables are created.');
    }

    // Start HTTP server
    server.listen(PORT, () => {
        console.log(`✅ Server started successfully!`);
        console.log(`📍 http://localhost:${PORT}`);
        console.log(`☠️ Kaala Council is live!`);
    });
};

// Handle graceful shutdown
process.on('SIGINT', async () => {
    console.log('🛑 Shutting down gracefully...');
    await pool.end();
    process.exit(0);
});

process.on('SIGTERM', async () => {
    console.log('🛑 Shutting down gracefully...');
    await pool.end();
    process.exit(0);
});

// Start the server
startServer();
