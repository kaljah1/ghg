const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const USERS_DB_PATH = process.env.USERS_DB_PATH || path.join(__dirname, 'users_v2.db');
const USER_DBS_DIR = process.env.USER_DBS_DIR || __dirname;

app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));

// --- Goals API ---

app.get('/api/goals/:year', authMiddleware, (req, res) => {
    const db = req.userDb;
    db.get("SELECT target_amount FROM goals WHERE year = ?", [req.params.year], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(row || { target_amount: 0 });
    });
});

app.get('/api/goals', authMiddleware, (req, res) => {
    const db = req.userDb;
    db.all("SELECT * FROM goals ORDER BY year DESC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.post('/api/goals', authMiddleware, (req, res) => {
    const db = req.userDb;
    const { year, target_amount } = req.body;
    db.run("INSERT OR REPLACE INTO goals (year, target_amount) VALUES (?, ?)", [year, target_amount], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logActivity(db, req.user.fullName, 'Goal Update', `Updated target for ${year} to ${target_amount}`);
        res.json({ message: 'Goal updated' });
    });
});

// --- Base Year API ---

app.get('/api/base-year', authMiddleware, (req, res) => {
    const db = req.userDb;
    db.get("SELECT year, locked FROM base_year WHERE id = 1", [], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.json({ year: null, locked: false });
        res.json({ year: row.year, locked: !!row.locked });
    });
});

app.post('/api/base-year', authMiddleware, (req, res) => {
    const db = req.userDb;
    const year = parseInt(req.body?.year, 10);

    if (!Number.isInteger(year) || year < 1900 || year > 2100) {
        return res.status(400).json({ error: 'Invalid base year' });
    }

    db.get("SELECT year, locked FROM base_year WHERE id = 1", [], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });

        if (row && row.year !== year && row.locked) {
            return res.status(409).json({ error: 'Base year is locked' });
        }

        if (row && row.year === year) {
            return res.json({ message: 'Base year unchanged', year });
        }

        db.run("INSERT OR REPLACE INTO base_year (id, year, locked) VALUES (1, ?, 1)", [year], function (err2) {
            if (err2) return res.status(500).json({ error: err2.message });
            res.json({ message: 'Base year set', year });
        });
    });
});

// --- Base Year Recalculation Log API ---

app.get('/api/base-year-recalculation', authMiddleware, (req, res) => {
    const db = req.userDb;
    // Ensure table exists for cached databases
    db.run(`CREATE TABLE IF NOT EXISTS recalculation_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        old_year INTEGER,
        new_year INTEGER,
        reason TEXT,
        user_name TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (err) => {
        if (err) return res.status(500).json({ error: err.message });
        db.all("SELECT * FROM recalculation_log ORDER BY timestamp DESC", [], (err2, rows) => {
            if (err2) return res.status(500).json({ error: err2.message });
            res.json(rows);
        });
    });
});

app.post('/api/base-year-recalculation', authMiddleware, (req, res) => {
    const db = req.userDb;
    const { year, reason } = req.body;
    const newYear = parseInt(year, 10);

    if (!Number.isInteger(newYear) || newYear < 1900 || newYear > 2100) {
        return res.status(400).json({ error: 'Invalid year' });
    }

    // Ensure table exists before transaction
    db.run(`CREATE TABLE IF NOT EXISTS recalculation_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        old_year INTEGER,
        new_year INTEGER,
        reason TEXT,
        user_name TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (err) => {
        if (err) return res.status(500).json({ error: err.message });

        // Get current base year for the log
        db.get("SELECT year FROM base_year WHERE id = 1", [], (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            const oldYear = row ? row.year : null;

            db.serialize(() => {
                // Update base year
                db.run("INSERT OR REPLACE INTO base_year (id, year, locked) VALUES (1, ?, 1)", [newYear]);

                // Add to recalculation log
                db.run("INSERT INTO recalculation_log (old_year, new_year, reason, user_name) VALUES (?, ?, ?, ?)",
                    [oldYear, newYear, reason || 'No reason provided', req.user.fullName],
                    function (err2) {
                        if (err2) return res.status(500).json({ error: err2.message });

                        // Also add to general activity log
                        logActivity(db, req.user.fullName, 'Base Year Change', `Base year changed from ${oldYear} to ${newYear}. Reason: ${reason}`, 'BY-1');

                        res.json({ message: 'Base year recalculated', newYear });
                    }
                );
            });
        });
    });
});

// --- Activity Log API ---

app.get('/api/activity-log', authMiddleware, (req, res) => {
    const db = req.userDb;
    // Ensure table exists
    db.run(`CREATE TABLE IF NOT EXISTS activity_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT,
        record_id TEXT,
        user_name TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
        details TEXT,
        ip_address TEXT
    )`, (err) => {
        if (err) return res.status(500).json({ error: err.message });

        db.all("SELECT * FROM activity_log ORDER BY timestamp DESC LIMIT 100", [], (err2, rows) => {
            if (err2) return res.status(500).json({ error: err2.message });
            res.json(rows);
        });
    });
});

app.use(express.static('public'));

// Root route to serve index.html
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Master database for user authentication
let usersDb;

// Cache for user databases
const userDbCache = {};

// Initialize Master Users Database
function initUsersDatabase() {
    usersDb = new sqlite3.Database(USERS_DB_PATH, (err) => {
        if (err) {
            console.error('Error opening users database:', err.message);
        } else {
            console.log('Connected to the users database.');
            createUsersTable();
        }
    });
}

function createUsersTable() {
    usersDb.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fullName TEXT NOT NULL,
        orgName TEXT NOT NULL,
        password TEXT NOT NULL,
        sector TEXT NOT NULL,
        email TEXT,
        jobTitle TEXT,
        department TEXT,
        phone TEXT,
        location TEXT,
        bio TEXT,
        profilePic TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`, (err) => {
        if (err) {
            console.error('Error creating users table:', err.message);
        } else {
            console.log('Users table ready.');
            // Migration: Add new columns if they don't exist
            const columns = ['email', 'jobTitle', 'department', 'phone', 'location', 'bio', 'profilePic', 'consolidationApproach', 'sector'];
            columns.forEach(col => {
                usersDb.run(`ALTER TABLE users ADD COLUMN ${col} TEXT`, (err) => {
                    // Ignore error if column already exists
                });
            });
        }
    });
}

// Get or create user-specific database
function getUserDatabase(userId, username) {
    // Check cache first
    if (userDbCache[userId]) {
        return userDbCache[userId];
    }

    // Sanitize username for filename (remove spaces and special characters)
    const sanitizedUsername = username.replace(/[^a-zA-Z0-9_-]/g, '_');
    const dbPath = path.join(USER_DBS_DIR, `${sanitizedUsername}.db`);

    const db = new sqlite3.Database(dbPath, (err) => {
        if (err) {
            console.error(`Error opening database for user ${username}:`, err.message);
        } else {
            console.log(`Connected to database for user ${username} (${sanitizedUsername}.db)`);
            initUserSchema(db);
        }
    });

    userDbCache[userId] = db;
    return db;
}

// Initialize schema for user-specific database
function initUserSchema(db) {
    db.serialize(() => {
        // Emissions Table with ISO 14064 fields
        db.run(`CREATE TABLE IF NOT EXISTS emissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            record_id TEXT,
            year INTEGER,
            month INTEGER,
            company_name TEXT,
            group_name TEXT,
            equipment_id TEXT,
            process_type TEXT,
            fuel_type TEXT,
            quantity REAL,
            unit TEXT,
            factor_source TEXT,
            ef_used_co2 REAL,
            ef_used_ch4 REAL,
            ef_used_n2o REAL,
            co2_emissions REAL,
            ch4_emissions REAL,
            n2o_emissions REAL,
            co2e_total REAL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            uncertainty REAL DEFAULT 0,
            status TEXT DEFAULT 'Verified',
            co2_biogenic REAL DEFAULT 0
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS custom_factors (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            co2_factor REAL,
            ch4_factor REAL,
            n2o_factor REAL,
            unit TEXT,
            hhv_factor REAL,
            usage TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            uncertainty REAL DEFAULT 0
        )`);

        // Migration: Add hhv_factor and usage if they don't exist
        db.run(`ALTER TABLE custom_factors ADD COLUMN hhv_factor REAL`, (err) => { });
        db.run(`ALTER TABLE custom_factors ADD COLUMN usage TEXT`, (err) => { });

        // MOVED: ISO 14064 Migrations
        db.run(`ALTER TABLE custom_factors ADD COLUMN uncertainty REAL`, (err) => { });
        db.run(`ALTER TABLE emissions ADD COLUMN uncertainty REAL DEFAULT 0`, (err) => { });
        db.run(`ALTER TABLE emissions ADD COLUMN status TEXT DEFAULT 'Verified'`, (err) => { });
        db.run(`ALTER TABLE emissions ADD COLUMN co2_biogenic REAL DEFAULT 0`, (err) => { });

        // Goals Table
        db.run(`CREATE TABLE IF NOT EXISTS goals (
            year INTEGER PRIMARY KEY,
            target_amount REAL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS base_year (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            year INTEGER NOT NULL,
            locked INTEGER NOT NULL DEFAULT 1,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // Facilities Table
        db.run(`CREATE TABLE IF NOT EXISTS facilities (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT,
            location TEXT,
            description TEXT,
            boundary_notes TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // Migration: Add facility_id to emissions if not exists
        db.run(`ALTER TABLE emissions ADD COLUMN facility_id INTEGER`, (err) => { });
        db.run(`ALTER TABLE facilities ADD COLUMN boundary_notes TEXT`, (err) => { });

        // Audit Log Table
        db.run(`CREATE TABLE IF NOT EXISTS audit_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            action TEXT,
            record_id TEXT,
            user_name TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            details TEXT
        )`);

        // Base Year Recalculation Log Table
        db.run(`CREATE TABLE IF NOT EXISTS recalculation_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            old_year INTEGER,
            new_year INTEGER,
            reason TEXT,
            user_name TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )`);

        // General Activity Log Table (New)
        db.run(`CREATE TABLE IF NOT EXISTS activity_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            action TEXT,
            record_id TEXT,
            user_name TEXT,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
            details TEXT,
            ip_address TEXT
        )`);
    });
}

// Helper to log user activity
function logActivity(db, username, action, details, recordId = null) {
    const sql = `INSERT INTO activity_log (action, record_id, user_name, details) VALUES (?, ?, ?, ?)`;
    db.run(sql, [action, recordId, username, details], (err) => {
        if (err) console.error('Logging error:', err.message);
    });
}

// Authentication Middleware
function authMiddleware(req, res, next) {
    const userId = req.headers['x-user-id'];

    if (!userId) {
        return res.status(401).json({ message: 'Authentication required' });
    }

    // Verify user exists
    usersDb.get('SELECT * FROM users WHERE id = ?', [userId], (err, user) => {
        if (err || !user) {
            return res.status(401).json({ message: 'Invalid user' });
        }

        req.user = user;
        req.userDb = getUserDatabase(userId, user.fullName);
        next();
    });
}

// --- Custom Factors API ---

// Add Custom Factor
app.post('/api/factors', authMiddleware, (req, res) => {
    const db = req.userDb;
    const { name, co2_factor, ch4_factor, n2o_factor, unit, hhv_factor, usage, uncertainty } = req.body;

    if (!name || co2_factor === undefined) {
        return res.status(400).json({ error: 'Name and CO2 Factor required' });
    }

    const sql = `INSERT INTO custom_factors (name, co2_factor, ch4_factor, n2o_factor, unit, hhv_factor, usage, uncertainty) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
    db.run(sql, [name, co2_factor, ch4_factor || 0, n2o_factor || 0, unit || 'quantity', hhv_factor || null, usage || '', uncertainty || 0], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logActivity(db, req.user.fullName, 'Factor Created', `Added custom factor: ${name} (CO2: ${co2_factor})`, this.lastID);
        res.json({ id: this.lastID, message: 'Factor saved' });
    });
});

// Get Custom Factors
app.get('/api/factors', authMiddleware, (req, res) => {
    const db = req.userDb;
    db.all("SELECT * FROM custom_factors ORDER BY name", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// Delete Custom Factor
app.delete('/api/factors/:id', authMiddleware, (req, res) => {
    const db = req.userDb;
    const factorId = req.params.id;
    db.run("DELETE FROM custom_factors WHERE id = ?", [factorId], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logActivity(db, req.user.fullName, 'Factor Deleted', `Deleted custom factor ID: ${factorId}`, factorId);
        res.json({ message: 'Deleted' });
    });
});

// --- Facilities API ---

app.post('/api/facilities', authMiddleware, (req, res) => {
    const db = req.userDb;
    const { name, location, boundary_notes } = req.body;

    if (!name) return res.status(400).json({ error: 'Name required' });

    db.run("INSERT INTO facilities (name, location, boundary_notes) VALUES (?, ?, ?)", [name, location, boundary_notes || ''], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logActivity(db, req.user.fullName, 'Facility Created', `Added new facility: ${name} in ${location}`, this.lastID);
        res.json({ id: this.lastID, message: 'Facility created' });
    });
});

app.get('/api/facilities', authMiddleware, (req, res) => {
    const db = req.userDb;
    db.all("SELECT * FROM facilities ORDER BY name", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

app.delete('/api/facilities/:id', authMiddleware, (req, res) => {
    const db = req.userDb;
    const facilityId = req.params.id;
    db.run("DELETE FROM facilities WHERE id = ?", [facilityId], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        logActivity(db, req.user.fullName, 'Facility Deleted', `Deleted facility ID: ${facilityId}`, facilityId);
        res.json({ message: 'Deleted' });
    });
});

// --- Auth Endpoints ---

app.post('/register', (req, res) => {
    const {
        fullName, orgName, password, sector,
        email, jobTitle, department, phone, location, bio
    } = req.body;
    console.log(`Attempting to register: ${fullName}`); // DEBUG

    if (!fullName || !orgName || !password || !sector) {
        return res.status(400).json({ message: 'All fields are required' });
    }

    // Check if user already exists
    usersDb.get('SELECT id FROM users WHERE fullName = ?', [fullName], (err, row) => {
        if (err) {
            console.error('DB Error checking user:', err); // DEBUG
            return res.status(500).json({ message: 'Database error checking user' });
        }
        if (row) {
            console.log(`User already exists: ${fullName}`); // DEBUG
            return res.status(409).json({ message: 'Username already exists' });
        }

        const hashed = bcrypt.hashSync(password, 10);
        console.log(`Password hashed for ${fullName}`); // DEBUG

        usersDb.run(`INSERT INTO users (fullName, orgName, password, sector, email, jobTitle, department, phone, location, bio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [fullName, orgName, hashed, sector, email, jobTitle, department, phone, location, bio],
            function (err) {
                if (err) {
                    console.error('Error inserting user:', err); // DEBUG
                    return res.status(500).json({ message: 'Error registering user' });
                }

                const userId = this.lastID;
                console.log(`User registered successfully. ID: ${userId}`); // DEBUG

                // Create user-specific database with username
                getUserDatabase(userId, fullName);

                res.status(201).json({
                    message: 'Registration successful',
                    userId: userId
                });
            }
        );
    });
});

app.post('/login', (req, res) => {
    const { name, password } = req.body;
    // console.log(`Login attempt for: ${name}`); // DEBUG // Reduced logs

    if (!name || !password) {
        return res.status(400).json({ message: 'Name and password are required' });
    }

    usersDb.get(`SELECT * FROM users WHERE fullName = ?`, [name], (err, user) => {
        if (err) {
            console.error('DB Error fetching user:', err); // DEBUG
            return res.status(500).json({ message: 'Database error' });
        }

        if (!user) {
            console.log(`User not found: ${name}`); // DEBUG
            return res.status(401).json({ message: 'Account not found. Please check your username or register a new account.' });
        }

        // console.log(`User found: ${user.fullName}, checking password...`); // DEBUG
        const isMatch = bcrypt.compareSync(password, user.password);

        if (!isMatch) {
            console.log(`Password mismatch for user: ${name}`); // DEBUG
            return res.status(401).json({ message: 'Invalid credentials' });
        }

        // console.log(`Login successful for: ${name}`); // DEBUG

        // Log Login Action
        const userDb = getUserDatabase(user.id, user.fullName);
        logActivity(userDb, user.fullName, 'User Login', `Logged into the platform. Sector: ${user.sector}`);

        res.json({
            message: 'Login successful',
            user: {
                id: user.id,
                fullName: user.fullName,
                orgName: user.orgName,
                sector: user.sector,
                email: user.email,
                jobTitle: user.jobTitle,
                department: user.department,
                phone: user.phone,
                location: user.location,
                bio: user.bio,
                profilePic: user.profilePic,
                consolidationApproach: user.consolidationApproach || 'Control'
            }
        });
    });
});

// --- Profile Management Endpoints ---

// Update User Profile
app.put('/api/users/:id', authMiddleware, (req, res) => {
    const userId = req.params.id;
    const { fullName, email, jobTitle, department, orgName, company, phone, location, bio, sector } = req.body;

    if (req.user.id != userId) {
        return res.status(403).json({ message: 'Unauthorized profile update' });
    }

    const finalOrgName = orgName || company || req.user.orgName;

    const sql = `
        UPDATE users 
        SET fullName = ?, email = ?, jobTitle = ?, department = ?, orgName = ?, phone = ?, location = ?, bio = ?, sector = ?, consolidationApproach = ?
        WHERE id = ?
    `;

    usersDb.run(sql, [
        fullName || req.user.fullName,
        email || req.user.email,
        jobTitle || req.user.jobTitle,
        department || req.user.department,
        finalOrgName,
        phone || req.user.phone,
        location || req.user.location,
        bio || req.user.bio,
        sector || req.user.sector,
        req.body.consolidationApproach || (req.user ? req.user.consolidationApproach : 'Control'),
        userId
    ], function (err) {
        if (err) {
            console.error('Error updating user:', err);
            return res.status(500).json({ message: 'Error updating profile', error: err.message });
        }
        logActivity(req.userDb, req.user.fullName, 'Profile Update', 'User updated their profile information and settings.');
        res.json({ message: 'Profile updated successfully' });
    });
});

// Update User Password
app.put('/api/users/:id/password', authMiddleware, (req, res) => {
    const userId = req.params.id;
    const { currentPassword, newPassword } = req.body;

    if (req.user.id != userId) {
        return res.status(403).json({ message: 'Unauthorized password update' });
    }

    usersDb.get('SELECT password FROM users WHERE id = ?', [userId], (err, row) => {
        if (err || !row) return res.status(500).json({ message: 'User not found' });

        const isMatch = bcrypt.compareSync(currentPassword, row.password);
        if (!isMatch) return res.status(401).json({ message: 'Current password incorrect' });

        const hashed = bcrypt.hashSync(newPassword, 10);
        usersDb.run('UPDATE users SET password = ? WHERE id = ?', [hashed, userId], (err) => {
            if (err) return res.status(500).json({ message: 'Error updating password' });
            res.json({ message: 'Password updated successfully' });
        });
    });
});

// --- Emissions Endpoints (Protected) ---

// Get all emissions for authenticated user
app.get('/api/emissions', authMiddleware, (req, res) => {
    const sql = `SELECT e.*, f.name as facility_name FROM emissions e LEFT JOIN facilities f ON e.facility_id = f.id ORDER BY e.year DESC, e.month DESC`;

    req.userDb.all(sql, [], (err, rows) => {
        if (err) {
            console.error(err);
            return res.status(500).json({ message: 'Error fetching emissions' });
        }
        res.json(rows);
    });
});

// Save a new emission record
app.post('/api/emissions', authMiddleware, (req, res) => {
    const data = req.body;

    // Support both nested emissions object and flat structure
    const emissions = data.emissions || {};
    const co2 = data.co2_emissions ?? emissions.co2 ?? 0;
    const ch4 = data.ch4_emissions ?? emissions.ch4 ?? 0;
    const n2o = data.n2o_emissions ?? emissions.n2o ?? 0;
    const total = data.co2e_total ?? emissions.totalCo2e ?? 0;

    // Support factor extraction
    const ef_co2 = data.ef_used_co2 ?? data.factorData?.co2 ?? data.specificFactors?.co2Raw ?? 0;
    const ef_ch4 = data.ef_used_ch4 ?? data.factorData?.ch4 ?? data.specificFactors?.n2oRaw ?? 0;
    const ef_n2o = data.ef_used_n2o ?? data.factorData?.n2o ?? data.specificFactors?.n2oRaw ?? 0;

    // Standardize IDs and Names
    const recordId = data.id || data.record_id || `rec-${Date.now()}`;
    const company = data.companyName || data.company_name || req.user.orgName || 'Unknown Company';
    const groupName = data.group || data.group_name || 'Unassigned';
    const equipment = data.equipment || data.equipment_id || 'N/A';
    const process = data.process || data.process_type || 'other';
    const fuel = data.fuel || data.fuel_type || 'N/A';
    const source = data.factor_source || (data.isSpecific ? 'specific' : 'standard');

    const sql = `INSERT INTO emissions 
        (record_id, year, month, company_name, group_name, equipment_id, process_type, fuel_type, quantity, unit, 
         factor_source, ef_used_co2, ef_used_ch4, ef_used_n2o, co2_emissions, ch4_emissions, n2o_emissions, co2e_total, 
         uncertainty, status, co2_biogenic, facility_id) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

    req.userDb.run(sql, [
        recordId, data.year || 2024, data.month || 1, company,
        groupName, equipment, process, fuel, data.amount || data.quantity || 0, data.unit || 'm3',
        source, ef_co2, ef_ch4, ef_n2o, co2, ch4, n2o, total,
        data.uncertainty || 0, data.status || 'Verified', data.co2_biogenic || 0, data.facilityId || data.facility_id || null
    ], function (err) {
        if (err) {
            console.error('Error saving emission:', err);
            return res.status(500).json({ message: 'Error saving record' });
        }
        logActivity(req.userDb, req.user.fullName, 'Emission Saved', `Added ${process} record (${total.toFixed(2)} tCO2e) for ${groupName}`, this.lastID);
        res.status(201).json({ message: 'Record saved', id: recordId });
    });
});

// Delete an emission record
app.delete('/api/emissions/:id', authMiddleware, (req, res) => {
    // We need to support deleting by 'id' (primary key) OR 'record_id' (string)
    // The query param :id is what we receive.
    // Try deleting by record_id first as that's what we use in frontend mostly? 
    // Wait, the frontend might send either. 
    // Let's assume the frontend sends the string record_id.
    const id = req.params.id;

    // We'll try to delete where record_id = id OR id = id (if integer-ish)
    // Safer to just use one consistent ID. Frontend uses record_id mostly.

    req.userDb.run(`DELETE FROM emissions WHERE record_id = ? OR id = ?`, [id, id], function (err) {
        if (err) {
            console.error('Error deleting emission:', err);
            return res.status(500).json({ message: 'Error deleting record' });
        }

        logActivity(req.userDb, req.user.fullName, 'Emission Deleted', `Deleted emission record: ${id}`, id);
        res.json({ message: 'Record deleted successfully' });
    });
});

// Update Record Status (Verification Workflow)
app.post('/api/emissions/:id/status', authMiddleware, (req, res) => {
    const { status } = req.body; // 'Draft', 'Verified', 'Rejected'
    const id = req.params.id;

    if (!['Draft', 'Verified', 'Rejected'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status' });
    }

    req.userDb.run(`UPDATE emissions SET status = ? WHERE record_id = ? OR id = ?`, [status, id, id], function (err) {
        if (err) return res.status(500).json({ message: 'Error updating status' });

        // Activity Log
        logActivity(req.userDb, req.user.fullName, 'Status Update', `Changed status of ${id} to ${status}`, id);
        res.json({ message: `Status updated to ${status}` });
    });
});

// Get Activity Log
app.get('/api/activity-log', authMiddleware, (req, res) => {
    const sql = `SELECT * FROM activity_log ORDER BY timestamp DESC LIMIT 500`;
    req.userDb.all(sql, [], (err, rows) => {
        if (err) {
            console.error('Error fetching activity log:', err);
            return res.status(500).json({ message: 'Error fetching activity log' });
        }
        res.json(rows);
    });
});

// Stats Endpoint for Dashboard
app.get('/api/stats', authMiddleware, (req, res) => {
    const sql = `
        SELECT 
            SUM(co2e_total) as totalEmissions,
            COUNT(*) as activeReports,
            (SELECT process_type FROM emissions GROUP BY process_type ORDER BY SUM(co2e_total) DESC LIMIT 1) as topSource
        FROM emissions
    `;

    req.userDb.get(sql, [], (err, row) => {
        if (err) return res.status(500).json({ message: 'Error fetching stats' });
        res.json(row);
    });
});

// Initialize and start server
initUsersDatabase();

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
