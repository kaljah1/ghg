const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcryptjs');

// Configuration
const USERS_DB_PATH = path.join(__dirname, 'users_v2.db');
const TEST_USER = {
    fullName: 'Test User',
    username: 'test',
    password: 'test',
    orgName: 'Global Energy Corp',
    sector: 'Oil & Gas',
    email: 'test@globalenergy.com',
    jobTitle: 'Environmental Manager',
    phone: '+1 555-0123',
    location: 'Houston, TX',
    bio: 'Lead auditor for GHG emissions verification.'
};

console.log('--- Starting Database Seeding ---');

// 1. Initialize Users Database
const usersDb = new sqlite3.Database(USERS_DB_PATH);

usersDb.serialize(() => {
    // Create Users Table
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
        consolidationApproach TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    // Check if user exists
    usersDb.get('SELECT id FROM users WHERE fullName = ?', [TEST_USER.username], (err, row) => {
        if (row) {
            console.log('User "test" already exists. Resetting data...');
            // In a real scenario we might delete, but let's just proceed to seeding the user DB
            seedUserDb(row.id, TEST_USER.username);
        } else {
            console.log('Creating user "test"...');
            const hashed = bcrypt.hashSync(TEST_USER.password, 10);
            usersDb.run(`INSERT INTO users (fullName, orgName, password, sector, email, jobTitle, department, phone, location, bio, consolidationApproach) 
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [TEST_USER.username, TEST_USER.orgName, hashed, TEST_USER.sector, TEST_USER.email,
                TEST_USER.jobTitle, 'HSE', TEST_USER.phone, TEST_USER.location, TEST_USER.bio, 'Control'],
                function (err) {
                    if (err) {
                        console.error('Error creating user:', err);
                        return;
                    }
                    console.log('User created with ID:', this.lastID);
                    seedUserDb(this.lastID, TEST_USER.username);
                }
            );
        }
    });
});

function seedUserDb(userId, username) {
    const dbPath = path.join(__dirname, `${username}.db`);
    const db = new sqlite3.Database(dbPath);
    console.log(`Seeding user database: ${dbPath}`);

    db.serialize(() => {
        // --- Create Tables ---
        createTables(db);

        // --- Seed Facilities ---
        const facilities = [
            { name: 'North Sea Platform Alpha', location: 'UK Continental Shelf', boundary_notes: 'Operational Control - 100%' },
            { name: 'Texas Permian Basin Site 4', location: 'Permian Basin, TX', boundary_notes: 'Operational Control - 80% JV' },
            { name: 'Refinery Unit B', location: 'Louisiana', boundary_notes: 'Wholly Owned' },
            { name: 'LNG Terminal South', location: 'Sabine Pass', boundary_notes: 'Operational Control' },
            { name: 'Onshore Pipeline Segment 12', location: 'Oklahoma', boundary_notes: 'Linear Asset' }
        ];

        db.run('DELETE FROM facilities'); // Clear existing
        facilities.forEach(fac => {
            db.run('INSERT INTO facilities (name, location, boundary_notes) VALUES (?, ?, ?)',
                [fac.name, fac.location, fac.boundary_notes]);
        });
        console.log(`Seeded ${facilities.length} facilities.`);

        // --- Seed Goals ---
        const goals = [];
        for (let y = 2016; y <= 2030; y++) {
            // Start at 60k and decrease by ~2% annually
            const target = Math.round(60000 * Math.pow(0.98, y - 2016));
            goals.push({ year: y, target });
        }
        goals.forEach(g => {
            db.run('INSERT OR REPLACE INTO goals (year, target_amount) VALUES (?, ?)', [g.year, g.target]);
        });
        console.log(`Seeded ${goals.length} goals (2016-2030).`);

        // ... existing custom factors seeding ...
        const factors = [
            { name: 'Custom Flare Mix A', co2: 2.3, warning: 5 },
            { name: 'Heavy Fuel Oil Type X', co2: 3.1, warning: 2 }
        ];
        factors.forEach(f => {
            db.run('INSERT INTO custom_factors (name, co2_factor, uncertainty) VALUES (?, ?, ?)',
                [f.name, f.co2, f.warning]);
        });

        // ... existing audit log seeding (keep as is or slightly increase) ...
        const actions = ['User Login', 'Settings Update', 'Emission Factor Change', 'Goal Update', 'Report Generated', 'Data Entry Completed'];
        const details = [
            'User logged in successfully',
            'Changed base year to 2018',
            'Updated GWP values to AR6',
            'Exported verification report for Year-End',
            'Added new facility: Regional Office West',
            'Modified boundary conditions for SCOPE 2 assets'
        ];

        db.run('DELETE FROM activity_log');
        const stmtLog = db.prepare('INSERT INTO activity_log (action, user_name, details, timestamp, record_id) VALUES (?, ?, ?, ?, ?)');
        for (let i = 0; i < 75; i++) {
            const date = new Date(Date.now() - Math.floor(Math.random() * 365 * 24 * 60 * 60 * 1000));
            const action = actions[Math.floor(Math.random() * actions.length)];
            const det = details[Math.floor(Math.random() * details.length)];
            stmtLog.run(action, 'Test User', det, date.toISOString(), `REC-${1000 + i}`);
        }
        stmtLog.finalize();

        // --- Seed Emissions Data (9 Years, Diverse Types) ---
        console.log('Generating multi-year diverse emissions data (2016-2024)...');
        db.run('DELETE FROM emissions');

        const years = Array.from({ length: 9 }, (_, i) => 2016 + i);
        const months = Array.from({ length: 12 }, (_, i) => i + 1);

        const emissionProfiles = [
            { type: 'Stationary Combustion', fuel: 'Natural Gas', unit: 'm3', factor: 2.3, scope: 1 },
            { type: 'Stationary Combustion', fuel: 'Diesel', unit: 'liters', factor: 2.68, scope: 1 },
            { type: 'Mobile Combustion', fuel: 'Motor Gasoline', unit: 'liters', factor: 2.31, scope: 1 },
            { type: 'Purchased Electricity', fuel: 'Grid Electricity', unit: 'kWh', factor: 0.45, scope: 2 },
            { type: 'Fugitive Emissions', fuel: 'HFC-134a', unit: 'kg', factor: 1430, scope: 1 }, // HFC factor is GWP-based
            { type: 'Purchased Heating', fuel: 'District Steam', unit: 'GJ', factor: 65.5, scope: 2 }
        ];

        db.all('SELECT id, name FROM facilities', [], (err, facs) => {
            if (err || facs.length === 0) return;

            db.serialize(() => {
                const stmtEm = db.prepare(`INSERT INTO emissions 
                    (year, month, co2_emissions, ch4_emissions, n2o_emissions, co2e_total, facility_id, 
                     record_id, company_name, group_name, equipment_id, process_type, fuel_type, quantity, unit, status) 
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

                facs.forEach((fac, facIdx) => {
                    years.forEach(year => {
                        // Yearly reduction trend: ~2.5% decrease per year from baseline 2016
                        const trendFactor = Math.pow(0.975, year - 2016);

                        months.forEach(month => {
                            // Assign a subset of emission types to each facility to make them different
                            // Fac 0: Heavy Industry (Stationary + Electricity)
                            // Fac 1: Logistics (Mobile + Fugitive)
                            // Fac 2: Office (Electricity + Heating)
                            // etc.

                            let typesToSeed = [];
                            if (facIdx === 0) typesToSeed = [0, 1, 3];
                            else if (facIdx === 1) typesToSeed = [2, 4];
                            else if (facIdx === 2) typesToSeed = [3, 5];
                            else typesToSeed = [0, 3]; // Default mix

                            typesToSeed.forEach(typeIdx => {
                                const profile = emissionProfiles[typeIdx];
                                const baseQty = (facIdx + 1) * 200 + Math.random() * 500;
                                const quantity = baseQty * trendFactor;

                                let co2, ch4, n2o, total;

                                if (profile.type === 'Fugitive Emissions') {
                                    co2 = 0; ch4 = 0; n2o = 0;
                                    total = quantity * profile.factor / 1000; // ton CO2e
                                } else {
                                    co2 = quantity * profile.factor / 1000; // Assuming factor is kg/unit
                                    ch4 = (quantity * 0.0001) / 1000;
                                    n2o = (quantity * 0.00001) / 1000;
                                    total = co2 + (ch4 * 25) + (n2o * 298);
                                }

                                stmtEm.run(
                                    year,
                                    month,
                                    parseFloat(co2.toFixed(4)),
                                    parseFloat(ch4.toFixed(4)),
                                    parseFloat(n2o.toFixed(4)),
                                    parseFloat(total.toFixed(4)),
                                    fac.id,
                                    `REC-${year}-${month}-${fac.id}-${typeIdx}`,
                                    'Global Energy Corp',
                                    fac.name,
                                    `EQ-${fac.id}-${typeIdx}`,
                                    profile.type,
                                    profile.fuel,
                                    parseFloat(quantity.toFixed(2)),
                                    profile.unit,
                                    'Verified'
                                );
                            });
                        });
                    });
                });
                stmtEm.finalize();
                console.log(`Seeded multi-year emissions for ${facs.length} facilities.`);
            });
        });

        console.log('--- Seeding Complete ---');
    });
}

function createTables(db) {
    db.serialize(() => {
        db.run(`CREATE TABLE IF NOT EXISTS facilities (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, location TEXT, description TEXT, boundary_notes TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);

        db.run(`CREATE TABLE IF NOT EXISTS goals (year INTEGER PRIMARY KEY, target_amount REAL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);

        db.run(`CREATE TABLE IF NOT EXISTS custom_factors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, co2_factor REAL, ch4_factor REAL, n2o_factor REAL, unit TEXT, hhv_factor REAL, usage TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, uncertainty REAL DEFAULT 0)`);

        db.run(`CREATE TABLE IF NOT EXISTS recalculation_log (id INTEGER PRIMARY KEY AUTOINCREMENT, old_year INTEGER, new_year INTEGER, reason TEXT, user_name TEXT, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)`);

        db.run(`CREATE TABLE IF NOT EXISTS activity_log (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, record_id TEXT, user_name TEXT, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP, details TEXT, ip_address TEXT)`);

        db.run(`CREATE TABLE IF NOT EXISTS emissions (
            id INTEGER PRIMARY KEY AUTOINCREMENT, record_id TEXT, year INTEGER, month INTEGER, company_name TEXT, group_name TEXT, equipment_id TEXT, process_type TEXT, fuel_type TEXT, quantity REAL, unit TEXT, factor_source TEXT, ef_used_co2 REAL, ef_used_ch4 REAL, ef_used_n2o REAL, co2_emissions REAL, ch4_emissions REAL, n2o_emissions REAL, co2e_total REAL, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP, uncertainty REAL DEFAULT 0, status TEXT DEFAULT 'Verified', co2_biogenic REAL DEFAULT 0, facility_id INTEGER
        )`);

        db.run(`CREATE TABLE IF NOT EXISTS base_year (id INTEGER PRIMARY KEY CHECK (id = 1), year INTEGER NOT NULL, locked INTEGER NOT NULL DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
    });
}
