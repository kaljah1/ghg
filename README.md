# GHG Reporting Platform

A modern, comprehensive greenhouse gas (GHG) emissions reporting and management platform.

## Features
- **Modern Dashboard**: Real-time visualization of emissions across 9 years (2016-2024).
- **Scope 1, 2, & 3 Support**: Dedicated calculators for stationary combustion, mobile combustion, fugitive emissions, and purchased energy.
- **Audit History**: Transparent tracking of all system actions (logins, recalculated baselines, data entries).
- **Target Tracking**: Compare performance against corporate sustainability goals up to 2030.
- **Facility Management**: Map emissions to specific organizational boundaries and sites.

## Quick Start

### 1. Prerequisites
- [Node.js](https://nodejs.org/) (v14 or higher)
- npm (usually comes with Node.js)

### 2. Installation
```bash
# Clone the repository (or extract the files)
cd ghg-platform

# Install dependencies
npm install
```

### 3. Initialize Test Data
```bash
# Run the seed script to create the 'test' user and sample data
npm run seed
```

### 4. Run the Application
```bash
# Start the server
npm start
```
The application will be available at `http://localhost:3000`.

## Deployment

### Environment Variables
For production deployment, you can configure the following environment variables:
- `PORT`: The port the server should listen on (defaults to 3000).
- `USERS_DB_PATH`: Path to the master users SQLite database.
- `USER_DBS_DIR`: Directory where individual user databases are stored.

### Hosting Platforms
This application is ready to be deployed on:
- **Heroku**: Uses the `Procfile` (or `npm start` by default).
- **Render / Railway**: Detects the `package.json` and runs `npm install` and `npm start`.
- **VPS (DigitalOcean/Linode)**: Use `pm2` to manage the Node.js process.

## Demonstration Credentials
- **Username**: `test`
- **Password**: `test`

---
*Developed for advanced agentic coding demonstration purposes.*
